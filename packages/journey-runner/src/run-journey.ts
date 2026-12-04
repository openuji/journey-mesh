import type {
  InputModalityDecision,
  JourneyPlan,
  JourneyPlanOperation,
  TransitionPlanOperation
} from "@openuji/journey-execution-model";

import { closeExecutorSession } from "./executors/cleanup.js";
import { executionWork } from "./executors/execution-work.js";
import type { JourneyDiagnosticDelivery } from "./diagnostics.js";
import { createFunctionalBudget, type FunctionalBudget } from "./clock.js";
import { assertTimeoutMs, withDeadline } from "./deadlines.js";
import type {
  JourneyExecutor,
  JourneyExecutorSession,
  JourneyExecutionContext,
  JourneyProfile
} from "./executors/contracts.js";
import type { JourneyEnvironment } from "./environment/contracts.js";
import { declaredEffectIds } from "./environment/effects.js";
import { errorToJourneyRunError, type JourneyRunError } from "./errors.js";
import { componentDescriptor, executionDescriptor, profileDescriptor } from "./observers/contracts.js";
import type { JourneyComponentDescriptor, JourneyExecutionDescriptor, JourneyObserver } from "./observers/contracts.js";
import type { ObserverDispatchPolicy } from "./observers/dispatch.js";
import { JourneyObserverDispatcher } from "./observers/journey-observer-dispatcher.js";
import { createObserverQuarantine, type ObserverQuarantine } from "./observers/quarantine.js";
import type { JourneyProgressSink } from "./progress/contracts.js";
import { defaultProgressTimeoutMs, JourneyProgressDispatcher } from "./progress/progress-dispatcher.js";
import { assessProfiles } from "./profiles/assess-profiles.js";
import { buildResult } from "./results/build-result.js";
import type {
  ExecutionResult,
  JourneyExecutionEvidence,
  JourneyOperationEvidence,
  JourneyOutcome,
  JourneyProfileAssessment,
  ResourceDisposition,
  RunResult
} from "./results/contracts.js";
import { combineOutcomes, failedOutcome, passedOutcome } from "./results/outcomes.js";
import { combineResourceDispositions, releasedResources, unknownResources } from "./results/resource-disposition.js";

export const defaultObserverTimeoutMs = 30_000;
export const defaultCleanupTimeoutMs = 30_000;

export type RunJourneyOptions = {
  plan: JourneyPlan;
  executor: JourneyExecutor;
  profiles: readonly JourneyProfile[];
  environment?: JourneyEnvironment;
  observers?: readonly JourneyObserver[];
  progress?: readonly JourneyProgressSink[];
  /** Await runtime diagnostics outside the functional execution clock. */
  diagnosticDelivery?: JourneyDiagnosticDelivery;
  runId?: string;
  /** External cancellation signal (e.g. user interrupt). Cancels functional work; cleanup has its own bounded window. */
  signal?: AbortSignal;
  /** Pausable wall-clock budget for functional execution only (paused during observation/progress/cleanup). */
  executionTimeoutMs?: number;
  /** Human-readable label for functional budget timeout errors. */
  executionTimeoutLabel?: string;
  /** Per-hook deadline for journey and executor observer callbacks. */
  observerTimeoutMs?: number;
  /**
   * Observer instances abandoned during this run. Pass one to inspect it after the run (for example
   * before collecting observer outputs); a fresh one is used otherwise.
   */
  observerQuarantine?: ObserverQuarantine;
  /** Per-phase (and per routed child) deadline for executor close and environment teardown. */
  cleanupTimeoutMs?: number;
  /** Per-event deadline for best-effort progress sinks. */
  progressTimeoutMs?: number;
};

type ProfileExecutionOutcome = Readonly<{
  execution: ExecutionResult;
  evidence: JourneyExecutionEvidence;
  resourceDisposition: ResourceDisposition;
}>;

type ExecutionBatch = Readonly<{
  outcome: JourneyOutcome;
  operations: readonly JourneyOperationEvidence[];
  resourceDisposition: ResourceDisposition;
}>;

type EntryMap = ReadonlyMap<string, string>;

type OperationFold = ExecutionBatch & Readonly<{ entries: EntryMap }>;

type ProfileExecutionInput = Readonly<{
  executor: JourneyExecutor;
  context: JourneyExecutionContext;
  environment?: JourneyEnvironment;
  observerDispatcher: JourneyObserverDispatcher;
  progress: JourneyProgressDispatcher;
  cleanupTimeoutMs: number;
  /** Runs cleanup outside the functional budget. */
  withoutBudget: FunctionalBudget["withoutBudget"];
}>;

export async function runJourney(options: RunJourneyOptions): Promise<RunResult> {
  if (options.profiles.length === 0) throw new Error("runJourney requires at least one profile");
  const label = options.executionTimeoutLabel ?? `Journey ${options.plan.id}`;
  assertRunDeadlines(options, label);
  assertEffectVerifier(options);
  const budget = createFunctionalBudget({ timeoutMs: options.executionTimeoutMs, label, externalSignal: options.signal });
  const execute = () => runJourneyInBudget(options, budget);
  try {
    return await (options.diagnosticDelivery
      ? options.diagnosticDelivery.duringExecution(budget.withoutBudget, execute) : execute());
  } finally { budget.stop(); }
}

async function runJourneyInBudget(options: RunJourneyOptions, budget: FunctionalBudget): Promise<RunResult> {
  const runId = options.runId ?? `run-${new Date().toISOString()}`;
  const observerTimeoutMs = options.observerTimeoutMs ?? defaultObserverTimeoutMs;
  const cleanupTimeoutMs = options.cleanupTimeoutMs ?? defaultCleanupTimeoutMs;
  const progressTimeoutMs = options.progressTimeoutMs ?? defaultProgressTimeoutMs;
  const observerErrors: JourneyRunError[] = [];
  const runErrors: JourneyRunError[] = [];
  const observerDispatch: ObserverDispatchPolicy = Object.freeze({
    signal: options.signal,
    timeoutMs: observerTimeoutMs,
    quarantine: options.observerQuarantine ?? createObserverQuarantine(),
    reportError: (error: JourneyRunError) => { observerErrors.push(Object.freeze({ ...error })); },
    reportSessionIntegrityError: (error: JourneyRunError) => { runErrors.push(Object.freeze({ ...error })); },
    withoutExecutionTimer: budget.withoutBudget
  });
  const observerDispatcher = new JourneyObserverDispatcher(options.observers ?? [], observerDispatch);
  const progress = new JourneyProgressDispatcher(options.progress ?? [], {
    timeoutMs: progressTimeoutMs,
    withoutExecutionTimer: budget.withoutBudget
  });

  await progress.publish({
    type: "run-started",
    runId,
    planId: options.plan.id,
    profileCount: options.profiles.length,
    operationsPerProfile: options.plan.operations.length
  });
  const runStartedAt = performance.now();

  let assessments: readonly JourneyProfileAssessment[] = [];
  const outcomes: ProfileExecutionOutcome[] = [];
  try {
    const candidates = await assessProfiles(options.profiles.map((profile, profileIndex) => Object.freeze({
      runId,
      executionId: `${safeSegment(profile.id)}-${String(profileIndex + 1).padStart(2, "0")}`,
      profile,
      plan: options.plan,
      signal: budget.signal,
      observerDispatch
    })));
    assessments = Object.freeze(candidates.map((candidate) => candidate.assessment));
    await progress.publish({ type: "profiles-assessed", runId, assessments });

    await observerDispatcher.runStarted({
      executor: componentDescriptor(options.executor),
      plan: options.plan,
      profiles: Object.freeze(options.profiles.map(profileDescriptor)),
      assessments,
      runId
    });
    outcomes.push(...await runApplicableProfiles(candidates, {
      executor: options.executor,
      environment: options.environment,
      observerDispatcher,
      progress,
      cleanupTimeoutMs,
      withoutBudget: budget.withoutBudget
    }));
  } finally {
    // Functional budget ends once profile execution ends so final observer/progress phases cannot trigger it.
    budget.stop();
  }

  const completed = {
    assessments,
    evidenceExecutions: outcomes.map((outcome) => outcome.evidence),
    executions: outcomes.map((outcome) => outcome.execution),
    plan: options.plan,
    runId,
    resourceDisposition: combineResourceDispositions(...outcomes.map((outcome) => outcome.resourceDisposition)),
    runErrors
  };
  const resultBeforeRunCompletion = buildResult({ ...completed, observerErrors });
  const errorsBeforeCompletion = observerErrors.length;
  await observerDispatcher.runCompleted(resultBeforeRunCompletion);
  const finalResult = observerErrors.length > errorsBeforeCompletion
    ? buildResult({ ...completed, observerErrors })
    : resultBeforeRunCompletion;

  await progress.publish({
    type: "run-completed",
    runId,
    ok: finalResult.ok,
    durationMs: performance.now() - runStartedAt
  });
  return finalResult;
}

async function runApplicableProfiles(
  candidates: Awaited<ReturnType<typeof assessProfiles>>,
  shared: Omit<ProfileExecutionInput, "context">
): Promise<ProfileExecutionOutcome[]> {
  const outcomes: ProfileExecutionOutcome[] = [];
  let quarantineReason: string | undefined;
  for (const candidate of candidates) {
    if (candidate.assessment.kind !== "applicable") continue;
    const outcome = quarantineReason
      ? await quarantinedProfileOutcome(candidate.context, quarantineReason, shared.observerDispatcher, shared.progress)
      : await runProfileExecution({ ...shared, context: candidate.context });
    outcomes.push(outcome);
    if (outcome.resourceDisposition.kind === "unknown" && !quarantineReason) {
      quarantineReason = `Previous profile ${candidate.context.profile.id} resource disposal is unknown; shared environment/session state cannot be reused`;
    }
  }
  return outcomes;
}

async function quarantinedProfileOutcome(
  context: JourneyExecutionContext,
  reason: string,
  observerDispatcher: JourneyObserverDispatcher,
  progress: JourneyProgressDispatcher
): Promise<ProfileExecutionOutcome> {
  const descriptor = executionDescriptor(context);
  const error = Object.assign(new Error(reason), { name: "CleanupQuarantineError" });
  const execution = executionResult(context, failedOutcome(error));
  await observerDispatcher.executionCompleted(descriptor, execution);
  await progress.publish({ type: "execution-completed", result: execution, durationMs: 0 });
  return Object.freeze({
    execution,
    evidence: Object.freeze({ executionId: context.executionId, profileId: context.profile.id, operations: Object.freeze([]) }),
    resourceDisposition: releasedResources
  });
}

async function runProfileExecution(input: ProfileExecutionInput): Promise<ProfileExecutionOutcome> {
  const { context, observerDispatcher, progress } = input;
  const descriptor = executionDescriptor(context);
  await progress.publish({
    type: "execution-started",
    runId: context.runId,
    executionId: context.executionId,
    profileId: context.profile.id
  });
  const executionStartedAt = performance.now();
  const batch = await runProfileBody(input, descriptor);
  const execution = executionResult(context, batch.outcome);
  await observerDispatcher.executionCompleted(descriptor, execution);

  await progress.publish({
    type: "execution-completed",
    result: execution,
    durationMs: performance.now() - executionStartedAt
  });
  return Object.freeze({
    execution,
    evidence: Object.freeze({
      executionId: context.executionId,
      profileId: context.profile.id,
      operations: batch.operations
    }),
    resourceDisposition: batch.resourceDisposition
  });
}

async function runProfileBody(
  input: ProfileExecutionInput,
  descriptor: JourneyExecutionDescriptor
): Promise<ExecutionBatch> {
  try {
    input.context.signal?.throwIfAborted();
    await input.observerDispatcher.executionStarted(descriptor);
    // Routing is resolved before shared fixture setup can change service state.
    const executors = new Map(input.context.plan.operations.map((operation) => [
      operation,
      Object.freeze(componentDescriptor(input.executor.describeOperation?.(operation) ?? input.executor))
    ]));
    return await withEnvironment(input, () => withExecutor(input, executors));
  } catch (error) {
    return emptyBatch(failedOutcome(error));
  }
}

async function withEnvironment(
  input: ProfileExecutionInput,
  execute: () => Promise<ExecutionBatch>
): Promise<ExecutionBatch> {
  const { context, environment } = input;
  if (!environment) return attemptBatch(execute);
  const setup = await attempt(async () => {
    context.signal?.throwIfAborted();
    await environment.setup?.(context);
    context.signal?.throwIfAborted();
  });
  const batch = setup.kind === "failed" ? emptyBatch(setup) : await attemptBatch(execute);
  const runTeardown = () => withDeadline(
    () => environment.teardown?.({ context, executionFailed: batch.outcome.kind === "failed" }),
    { label: "Environment teardown", timeoutMs: input.cleanupTimeoutMs }
  );
  const cleanup = await attemptCleanup(() => input.withoutBudget(runTeardown));
  return Object.freeze({
    ...batch,
    outcome: combineOutcomes(batch.outcome, cleanup.outcome, "cleanup"),
    resourceDisposition: combineResourceDispositions(batch.resourceDisposition, cleanup.resourceDisposition)
  });
}

async function withExecutor(
  input: ProfileExecutionInput,
  executors: ReadonlyMap<JourneyPlanOperation, JourneyComponentDescriptor>
): Promise<ExecutionBatch> {
  try {
    const work = executionWork(input.context.signal);
    const execution = input.executor.createSession({ context: sessionContext(input.context, work) });
    // Closing on cancellation also interrupts pending browser/device commands.
    let closing: Promise<void> | undefined;
    const close = (executionFailed: boolean) => closing ??= Promise.resolve().then(() =>
      closeExecutorSession(execution, { executionFailed, timeoutMs: input.cleanupTimeoutMs }));
    const onAbort = () => { void close(true).catch(() => {}); };
    input.context.signal?.addEventListener("abort", onAbort, { once: true });
    const startup = await attempt(() => work.run("executor startup", () => execution.start()));
    const batch = startup.kind === "failed" ? emptyBatch(startup) :
      await attemptBatch(() => runOperations(input, execution, executors, work));
    input.context.signal?.removeEventListener("abort", onAbort);
    const cleanup = await attemptCleanup(() => input.withoutBudget(() => close(batch.outcome.kind === "failed")));
    return Object.freeze({
      ...batch,
      outcome: combineOutcomes(batch.outcome, cleanup.outcome, "cleanup"),
      resourceDisposition: combineResourceDispositions(batch.resourceDisposition, cleanup.resourceDisposition, work.disposition())
    });
  } catch (error) {
    // createSession failed before returning a handle that could be closed.
    return emptyBatch(failedOutcome(error));
  }
}

/** Unsafe observer session work leaves this session's resource disposal unconfirmed. */
function sessionContext(context: JourneyExecutionContext, work: ReturnType<typeof executionWork>): JourneyExecutionContext {
  const policy = context.observerDispatch;
  return Object.freeze({
    ...context,
    observerDispatch: Object.freeze({
      ...policy,
      reportSessionIntegrityError(error: JourneyRunError) {
        work.unconfirmed(error);
        if (context.signal?.aborted) policy?.reportSessionIntegrityError?.(error);
      }
    })
  });
}

async function runOperations(
  input: ProfileExecutionInput,
  session: JourneyExecutorSession,
  executors: ReadonlyMap<JourneyPlanOperation, JourneyComponentDescriptor>,
  work: ReturnType<typeof executionWork>
): Promise<ExecutionBatch> {
  const { context, progress } = input;
  const completed = await context.plan.operations.reduce<Promise<OperationFold>>(async (pending, operation, index) => {
    const previous = await pending;
    if (previous.outcome.kind === "failed") return previous;
    const operationProgress = {
      executionId: context.executionId,
      profileId: context.profile.id,
      operation,
      position: index + 1,
      total: context.plan.operations.length
    };
    await progress.publish({ type: "operation-started", ...operationProgress });
    const startedAt = performance.now();
    try {
      const entries = await work.run(`operation ${operation.id}`, () => executeOperation(input, session, previous.entries, operation));
      await progress.publish({
        type: "operation-completed", ...operationProgress, durationMs: performance.now() - startedAt
      });
      return Object.freeze({
        entries,
        resourceDisposition: releasedResources,
        outcome: passedOutcome,
        operations: Object.freeze([...previous.operations, operationEvidence(operation, executors.get(operation)!, passedOutcome)])
      });
    } catch (error) {
      const outcome = failedOutcome(error);
      await progress.publish({
        type: "operation-failed", ...operationProgress,
        durationMs: performance.now() - startedAt,
        error: errorToJourneyRunError(error)
      });
      return Object.freeze({
        entries: previous.entries,
        resourceDisposition: releasedResources,
        outcome,
        operations: Object.freeze([...previous.operations, operationEvidence(operation, executors.get(operation)!, outcome)])
      });
    }
  }, Promise.resolve(Object.freeze({ ...emptyBatch(passedOutcome), entries: new Map<string, string>() })));
  return Object.freeze({ outcome: completed.outcome, operations: completed.operations, resourceDisposition: completed.resourceDisposition });
}

async function executeOperation(
  input: ProfileExecutionInput,
  session: JourneyExecutorSession,
  currentEntries: EntryMap,
  operation: JourneyPlanOperation
): Promise<EntryMap> {
  input.context.signal?.throwIfAborted();
  const entries = await ensureEntryOpen(session, currentEntries, operation);
  input.context.signal?.throwIfAborted();
  if (operation.kind === "state") {
    await session.assertState(operation);
  } else if (operation.kind === "transition") {
    const decision = await selectInputModality(operation, input.context);
    await session.performTransition(operation, decision);
    input.context.signal?.throwIfAborted();
    await verifyEffects(input, operation, decision);
  } else {
    await session.recordControlFlow(operation);
  }
  return entries;
}

/** Every modeled effect is verified by the environment; none is ever skipped. */
async function verifyEffects(
  input: ProfileExecutionInput,
  operation: TransitionPlanOperation,
  decision: InputModalityDecision | undefined
): Promise<void> {
  const { context, environment } = input;
  for (const effect of operation.effects) {
    context.signal?.throwIfAborted();
    if (!environment?.verifyEffect) throw new Error(`No environment verifies effect ${effect.id}`);
    await environment.verifyEffect({ context, operation, effect, decision });
  }
}

async function selectInputModality(
  operation: TransitionPlanOperation,
  context: JourneyExecutionContext
): Promise<InputModalityDecision | undefined> {
  if (operation.activation.requiredInputModalityProfiles.length === 0) return undefined;
  if (!context.profile.selectInputModality) {
    throw new Error(`Profile ${context.profile.id} has no input modality selector for transition ${operation.transition.id}`);
  }
  return context.profile.selectInputModality(operation, context);
}

async function ensureEntryOpen(
  execution: JourneyExecutorSession,
  entries: EntryMap,
  operation: JourneyPlanOperation
): Promise<EntryMap> {
  if (!operation.entryBinding) return entries;
  const sessionKey = JSON.stringify([operation.segment, operation.actorId, operation.touchpointId]);
  const entryKey = `${operation.entry.id}\u0000${operation.entryBinding.id}\u0000${operation.entryBinding.value}`;
  if (entries.get(sessionKey) === entryKey) return entries;
  await execution.openEntry(operation);
  return new Map([...entries, [sessionKey, entryKey]]);
}

async function attempt(work: () => Promise<void> | void): Promise<JourneyOutcome> {
  try {
    await work();
    return passedOutcome;
  } catch (error) {
    return failedOutcome(error);
  }
}

async function attemptCleanup(
  work: () => Promise<void> | void
): Promise<Readonly<{ outcome: JourneyOutcome; resourceDisposition: ResourceDisposition }>> {
  try {
    await work();
    return { outcome: passedOutcome, resourceDisposition: releasedResources };
  } catch (error) {
    return { outcome: failedOutcome(error), resourceDisposition: unknownResources([errorToJourneyRunError(error)]) };
  }
}

async function attemptBatch(work: () => Promise<ExecutionBatch>): Promise<ExecutionBatch> {
  try {
    return await work();
  } catch (error) {
    return emptyBatch(failedOutcome(error));
  }
}

function emptyBatch(outcome: JourneyOutcome): ExecutionBatch {
  return Object.freeze({ outcome, operations: Object.freeze([]), resourceDisposition: releasedResources });
}

function executionResult(context: JourneyExecutionContext, outcome: JourneyOutcome): ExecutionResult {
  return Object.freeze({ executionId: context.executionId, profileId: context.profile.id, outcome });
}

/** A plan whose modeled effects no environment can verify never starts, so no effect is skipped. */
function assertEffectVerifier(options: RunJourneyOptions): void {
  const effects = declaredEffectIds(options.plan.operations);
  if (effects.length && !options.environment?.verifyEffect) {
    throw new Error(`Plan ${options.plan.id} declares effects ${effects.join(", ")} but no environment verifies them`);
  }
}

/** Every deadline is checked before any effect, so an invalid one cannot fail first during cleanup. */
function assertRunDeadlines(options: RunJourneyOptions, executionLabel: string): void {
  assertTimeoutMs(options.executionTimeoutMs, executionLabel);
  assertTimeoutMs(options.observerTimeoutMs, "Observer");
  assertTimeoutMs(options.cleanupTimeoutMs, "Cleanup");
  assertTimeoutMs(options.progressTimeoutMs, "Progress");
}

function safeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "-");
}

function operationEvidence(
  operation: JourneyPlanOperation,
  executor: JourneyComponentDescriptor,
  outcome: JourneyOutcome
): JourneyOperationEvidence {
  return Object.freeze({
    operationId: operation.id,
    ...(operation.source?.references ? { source: Object.freeze({ references: Object.freeze(Object.fromEntries(
      Object.entries(operation.source.references).map(([key, value]) => [key, typeof value === "string" ? value : Object.freeze([...value])])
    )) }) } : {}),
    operationKind: operation.kind,
    executor,
    outcome
  });
}
