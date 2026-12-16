import type { EntryTarget, InputModalityDecision, JourneyPlanOperation, StatePlanOperation, TransitionPlanOperation } from "@journey-mesh/execution-model";
import type { FunctionalBudget } from "./clock.js";
import { authorizeContinuation, continueAfter, type Continuation, type ContinuationAuthorization } from "./continuation.js";
import type { JourneyDiagnosticDelivery } from "./diagnostics.js";
import { openingOf } from "./entry-opening.js";
import type { JourneyEnvironment } from "./environment/contracts.js";
import type { JourneyRunError } from "./errors.js";
import type { JourneyExecutor, JourneyExecutorSession, JourneySessionContext } from "./executors/contracts.js";
import { assertExecutorSession } from "./executors/validate-session.js";
import { withResourceScope, type LateCompensationFailure, type ResourceScope } from "./resource-scope.js";
import type { JourneyOutcome, ResourceDisposition } from "./results/contracts.js";
import { combineOutcomes, failedOutcome } from "./results/outcomes.js";

export type JourneySessionOptions<C extends JourneySessionContext = JourneySessionContext> = Readonly<{
  executor: JourneyExecutor;
  context: C;
  environment?: JourneyEnvironment;
  diagnosticDelivery?: JourneyDiagnosticDelivery;
  cleanupTimeoutMs?: number;
  onLateCompensationError?: (failure: LateCompensationFailure) => void;
  /** Runs cleanup outside the functional budget. */
  withoutBudget?: FunctionalBudget["withoutBudget"];
}>;

/** One live session: its fixtures are set up and its executor is started. */
export type JourneySession = Readonly<{
  /** Cancellation stops the wait for `work`; work still running then leaves the session's disposal unconfirmed. */
  during<T>(label: string, work: () => Promise<T>): Promise<T>;
  /** Open the entry `operation` starts from, unless it is open already. */
  open(operation: EntryTarget): Promise<void>;
  /** Perform one operation as decided, and verify every effect it models. */
  run(operation: JourneyPlanOperation, decision?: InputModalityDecision): Promise<void>;
  /** Whether further interaction may follow a failed attempt: the attempt observed no change and the source State holds again. */
  authorizeContinuation(failure: unknown): Promise<ContinuationAuthorization>;
  /** After `run` failed, take the transition through one of the decision's fallbacks, when the evidence allows it. */
  continueWith(operation: TransitionPlanOperation, decision: InputModalityDecision, failure: unknown): Promise<Continuation>;
}>;

export type SettledJourneySession<T> = Readonly<{
  /** Absent when the session never got as far as a result. */
  value?: T;
  outcome: JourneyOutcome;
  resourceDisposition: ResourceDisposition;
}>;

/**
 * One resource scope owns the session's environment fixtures, executor session and routed children.
 * Teardown is registered first, so it runs last, after a failed or abandoned setup too.
 */
export async function withJourneySession<T extends Readonly<{ outcome: JourneyOutcome }>>(
  options: JourneySessionOptions,
  work: (session: JourneySession) => Promise<T>
): Promise<SettledJourneySession<T>> {
  const { context, environment } = options;
  let executionFailed = true;
  const settlement = await withResourceScope({
    signal: context.signal, cleanupTimeoutMs: options.cleanupTimeoutMs, runCleanup: options.withoutBudget,
    diagnosticDelivery: options.diagnosticDelivery, onLateCompensationError: options.onLateCompensationError
  }, async (resources) => {
    resources.defer("Environment teardown", (signal) => environment?.teardown?.({ context: { ...context, signal }, executionFailed }));
    const value = await work(await openSession(options, resources));
    executionFailed = value.outcome.kind === "failed";
    return value;
  });
  const outcome = settlement.kind === "completed" ? settlement.value.outcome : failedOutcome(settlement.error);
  return Object.freeze({
    ...(settlement.kind === "completed" ? { value: settlement.value } : {}),
    outcome: settlement.cleanupErrors.reduce((combined, error) => combineOutcomes(combined, failedOutcome(error), "cleanup"), outcome),
    resourceDisposition: settlement.disposition
  });
}

async function openSession(options: JourneySessionOptions, resources: ResourceScope): Promise<JourneySession> {
  const { context, environment, executor } = options;
  await resources.run("environment setup", () => environment?.setup?.(context, resources));
  const execution = assertExecutorSession(executor.createSession({ context: observedContext(context, resources), resources }), executor.name);
  // Registered before start, so a partially started session is closed too.
  resources.defer("Executor cleanup", () => execution.close?.());
  await resources.run("executor startup", () => execution.start());
  const entries = new Map<string, string>();
  /** The States asserted since the last movement: together, the source of the next one. */
  let source: readonly StatePlanOperation[] = [];
  const run = async (operation: JourneyPlanOperation, decision?: InputModalityDecision) => {
    await performOperation(options, execution, operation, decision);
    source = operation.kind === "state" ? [...source, operation] : [];
  };
  const confirmSource = () => confirmStates(execution, source);
  return Object.freeze({
    during: <T>(label: string, work: () => Promise<T>) => resources.run(label, work),
    open: (operation: EntryTarget) => openEntry(execution, entries, operation),
    run,
    authorizeContinuation: (failure: unknown) => authorizeContinuation(failure, confirmSource),
    continueWith: (operation: TransitionPlanOperation, decision: InputModalityDecision, failure: unknown) => continueAfter(operation, decision, failure, {
      confirmSource,
      establishesStart: (materialization) => executor.establishesStart?.(operation, materialization) ?? false,
      perform: (fallback) => run(operation, fallback)
    })
  });
}

async function confirmStates(execution: JourneyExecutorSession, states: readonly StatePlanOperation[]): Promise<void> {
  if (!states.length) throw new Error("no State was asserted since the movement before it");
  if (!execution.confirmState) throw new Error("the executor cannot confirm a State again");
  for (const state of states) await execution.confirmState(state);
}

/** Unsafe observer session work leaves this session's resource disposal unconfirmed. */
function observedContext(context: JourneySessionContext, resources: ResourceScope): JourneySessionContext {
  const policy = context.observerDispatch;
  return Object.freeze({
    ...context,
    observerDispatch: Object.freeze({
      ...policy,
      reportSessionIntegrityError(error: JourneyRunError) {
        resources.unconfirmed(error);
        if (context.signal?.aborted) policy?.reportSessionIntegrityError?.(error);
      }
    })
  });
}

async function openEntry(execution: JourneyExecutorSession, entries: Map<string, string>, operation: EntryTarget): Promise<void> {
  const opening = openingOf(operation);
  if (operation.opensEntry === false || !opening) return;
  const sessionKey = JSON.stringify([operation.segment, operation.actorId, operation.touchpointId]);
  const entryKey = `${opening.entry.id}\u0000${opening.entryBinding.id}\u0000${opening.entryBinding.value}`;
  if (operation.opensEntry !== true && entries.get(sessionKey) === entryKey) return;
  await execution.openEntry(operation);
  entries.set(sessionKey, entryKey);
}

async function performOperation(
  options: JourneySessionOptions, execution: JourneyExecutorSession, operation: JourneyPlanOperation, decision: InputModalityDecision | undefined
): Promise<void> {
  const { context, executor } = options;
  context.signal?.throwIfAborted();
  if (operation.kind === "state") return execution.assertState(operation);
  if (operation.kind === "control-flow") return execution.recordControlFlow(operation);
  if (operation.kind !== "transition") {
    throw new Error(`Operation ${(operation as { id?: string }).id ?? "unknown"} has non-executable kind ${String((operation as { kind?: unknown }).kind)}`);
  }
  if (decision) executor.validateTransitionDecision?.(operation, decision);
  await execution.performTransition(operation, decision);
  context.signal?.throwIfAborted();
  await verifyEffects(options, operation, decision);
}

/** Every modeled effect is verified by the environment; none is ever skipped. */
async function verifyEffects(
  { context, environment }: JourneySessionOptions, operation: TransitionPlanOperation, decision: InputModalityDecision | undefined
): Promise<void> {
  for (const effect of operation.effects) {
    context.signal?.throwIfAborted();
    if (!environment?.verifyEffect) throw new Error(`No environment verifies effect ${effect.id}`);
    await environment.verifyEffect({ context, operation, effect, decision });
  }
}
