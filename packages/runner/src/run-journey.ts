import type {
  InputModalityDecision,
  JourneyPlan,
  JourneyPlanOperation,
  TransitionPlanOperation
} from "@journey-mesh/execution-model";
import { declaredInputModalityDecision } from "./input-modes/declared-decision.js";
import { openingProblem } from "./entry-opening.js";
import { withJourneySession, type JourneySession, type JourneySessionOptions } from "./journey-session.js";
import { planTransitionProblem } from "./transition-operation.js";

import type { JourneyDiagnosticDelivery } from "./diagnostics.js";
import { createFunctionalBudget, type FunctionalBudget } from "./clock.js";
import { assertTimeoutMs } from "./deadlines.js";
import type { JourneyExecutor, JourneyExecutionContext, JourneyInputMode } from "./executors/contracts.js";
import type { JourneyEnvironment } from "./environment/contracts.js";
import { declaredEffectIds } from "./environment/effects.js";
import { errorToJourneyRunError, type JourneyRunError } from "./errors.js";
import { componentDescriptor, executionDescriptor, inputModeDescriptor } from "./observers/contracts.js";
import type { JourneyComponentDescriptor, JourneyExecutionDescriptor, JourneyObserver } from "./observers/contracts.js";
import type { ObserverDispatchPolicy } from "./observers/dispatch.js";
import { JourneyObserverDispatcher } from "./observers/journey-observer-dispatcher.js";
import { createObserverQuarantine, type ObserverQuarantine } from "./observers/quarantine.js";
import type { JourneyProgressSink } from "./progress/contracts.js";
import { defaultProgressTimeoutMs, JourneyProgressDispatcher } from "./progress/progress-dispatcher.js";
import { assessInputModes } from "./input-modes/assess-input-modes.js";
import { buildResult } from "./results/build-result.js";
import type {
  ContinuationEvidence,
  ExecutionResult,
  JourneyExecutionEvidence,
  JourneyOperationEvidence,
  JourneyOutcome,
  JourneyInputModeAssessment,
  ResourceDisposition,
  RunResult
} from "./results/contracts.js";
import { failedOutcome, passedOutcome } from "./results/outcomes.js";
import { combineResourceDispositions, releasedResources } from "./results/resource-disposition.js";
import type { LateCompensationFailure } from "./resource-scope.js";

export const defaultObserverTimeoutMs = 30_000;
export const defaultCleanupTimeoutMs = 30_000;

export type RunJourneyOptions = {
  plan: JourneyPlan;
  executor: JourneyExecutor;
  inputModes: readonly JourneyInputMode[];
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
  /** Deadline of each disposal step: executor close, each routed child, environment teardown. */
  cleanupTimeoutMs?: number;
  /** Per-event deadline for best-effort progress sinks. */
  progressTimeoutMs?: number;
  /** Observes failures of late resource compensation that runs after a disposal window expired. */
  onLateCompensationError?: (failure: LateCompensationFailure) => void;
};

type InputModeExecutionOutcome = Readonly<{
  execution: ExecutionResult;
  evidence: JourneyExecutionEvidence;
  resourceDisposition: ResourceDisposition;
}>;

type ExecutionBatch = Readonly<{
  outcome: JourneyOutcome;
  operations: readonly JourneyOperationEvidence[];
}>;

type InputModeBatch = ExecutionBatch & Readonly<{ resourceDisposition: ResourceDisposition }>;

type InputModeExecutionInput = JourneySessionOptions<JourneyExecutionContext> & Readonly<{
  observerDispatcher: JourneyObserverDispatcher;
  progress: JourneyProgressDispatcher;
}>;

export async function runJourney(options: RunJourneyOptions): Promise<RunResult> {
  if (options.inputModes.length === 0) throw new Error("runJourney requires at least one input mode");
  const label = options.executionTimeoutLabel ?? `Journey ${options.plan.id}`;
  assertRunDeadlines(options, label);
  assertEntryOpenings(options);
  assertTransitionOperations(options);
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
    inputModeCount: options.inputModes.length,
    operationsPerInputMode: options.plan.operations.length
  });
  const runStartedAt = performance.now();

  let assessments: readonly JourneyInputModeAssessment[] = [];
  const outcomes: InputModeExecutionOutcome[] = [];
  try {
    const candidates = await assessInputModes(options.inputModes.map((inputMode, inputModeIndex) => Object.freeze({
      runId,
      executionId: `${safeSegment(inputMode.id)}-${String(inputModeIndex + 1).padStart(2, "0")}`,
      inputMode,
      plan: options.plan,
      signal: budget.signal,
      observerDispatch
    })));
    assessments = Object.freeze(candidates.map((candidate) => candidate.assessment));
    await progress.publish({ type: "input-modes-assessed", runId, assessments });

    await observerDispatcher.runStarted({
      executor: componentDescriptor(options.executor),
      plan: options.plan,
      inputModes: Object.freeze(options.inputModes.map(inputModeDescriptor)),
      assessments,
      runId
    });
    outcomes.push(...await runApplicableInputModes(candidates, {
      executor: options.executor,
      environment: options.environment,
      observerDispatcher,
      progress,
      diagnosticDelivery: options.diagnosticDelivery,
      cleanupTimeoutMs,
      onLateCompensationError: options.onLateCompensationError,
      withoutBudget: budget.withoutBudget
    }));
  } finally {
    // Functional budget ends once input mode execution ends so final observer/progress phases cannot trigger it.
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

async function runApplicableInputModes(
  candidates: Awaited<ReturnType<typeof assessInputModes>>,
  shared: Omit<InputModeExecutionInput, "context">
): Promise<InputModeExecutionOutcome[]> {
  const outcomes: InputModeExecutionOutcome[] = [];
  let quarantineReason: string | undefined;
  for (const candidate of candidates) {
    if (candidate.assessment.kind !== "applicable") continue;
    const outcome = quarantineReason
      ? await quarantinedInputModeOutcome(candidate.context, quarantineReason, shared.observerDispatcher, shared.progress)
      : await runInputModeExecution({ ...shared, context: candidate.context });
    outcomes.push(outcome);
    if (outcome.resourceDisposition.kind === "unknown" && !quarantineReason) {
      quarantineReason = `Previous input mode ${candidate.context.inputMode.id} resource disposal is unknown; shared environment/session state cannot be reused`;
    }
  }
  return outcomes;
}

async function quarantinedInputModeOutcome(
  context: JourneyExecutionContext,
  reason: string,
  observerDispatcher: JourneyObserverDispatcher,
  progress: JourneyProgressDispatcher
): Promise<InputModeExecutionOutcome> {
  const descriptor = executionDescriptor(context);
  const error = Object.assign(new Error(reason), { name: "CleanupQuarantineError" });
  const execution = executionResult(context, failedOutcome(error));
  await observerDispatcher.executionCompleted(descriptor, execution);
  await progress.publish({ type: "execution-completed", result: execution, durationMs: 0 });
  return Object.freeze({
    execution,
    evidence: Object.freeze({ executionId: context.executionId, inputModeId: context.inputMode.id, operations: Object.freeze([]) }),
    resourceDisposition: releasedResources
  });
}

async function runInputModeExecution(input: InputModeExecutionInput): Promise<InputModeExecutionOutcome> {
  const { context, observerDispatcher, progress } = input;
  const descriptor = executionDescriptor(context);
  await progress.publish({
    type: "execution-started",
    runId: context.runId,
    executionId: context.executionId,
    inputModeId: context.inputMode.id
  });
  const executionStartedAt = performance.now();
  const batch = await runInputModeBody(input, descriptor);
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
      inputModeId: context.inputMode.id,
      operations: batch.operations
    }),
    resourceDisposition: batch.resourceDisposition
  });
}

async function runInputModeBody(
  input: InputModeExecutionInput,
  descriptor: JourneyExecutionDescriptor
): Promise<InputModeBatch> {
  let executors: ReadonlyMap<JourneyPlanOperation, JourneyComponentDescriptor>;
  try {
    input.context.signal?.throwIfAborted();
    await input.observerDispatcher.executionStarted(descriptor);
    // Routing is resolved before shared fixture setup can change service state.
    executors = new Map(input.context.plan.operations.map((operation) => [
      operation,
      Object.freeze(componentDescriptor(input.executor.describeOperation?.(operation) ?? input.executor))
    ]));
  } catch (error) {
    // Nothing is acquired before the resource scope opens, so nothing can be left behind.
    return Object.freeze({ ...emptyBatch(failedOutcome(error)), resourceDisposition: releasedResources });
  }
  return executePlan(input, executors);
}

/** Run the plan in one session, then report what it did together with what its disposal confirmed. */
async function executePlan(
  input: InputModeExecutionInput,
  executors: ReadonlyMap<JourneyPlanOperation, JourneyComponentDescriptor>
): Promise<InputModeBatch> {
  const { value, outcome, resourceDisposition } = await withJourneySession(input, (session) => runOperations(input, session, executors));
  return Object.freeze({ outcome, operations: value?.operations ?? Object.freeze([]), resourceDisposition });
}

async function runOperations(
  input: InputModeExecutionInput,
  session: JourneySession,
  executors: ReadonlyMap<JourneyPlanOperation, JourneyComponentDescriptor>
): Promise<ExecutionBatch> {
  const { context, progress } = input;
  const operations: JourneyOperationEvidence[] = [];
  /** The first failure stays the outcome, also when the journey goes on with a fallback. */
  let outcome: JourneyOutcome = passedOutcome;
  for (const [index, operation] of context.plan.operations.entries()) {
    const operationProgress = {
      executionId: context.executionId,
      inputModeId: context.inputMode.id,
      operation,
      position: index + 1,
      total: context.plan.operations.length
    };
    await progress.publish({ type: "operation-started", ...operationProgress });
    const startedAt = performance.now();
    const failed = await session.during(`operation ${operation.id}`, () => executeOperation(context, session, operation))
      .catch((error: unknown): FailedOperation => ({ error }));
    const durationMs = performance.now() - startedAt;
    if (!failed) {
      await progress.publish({ type: "operation-completed", ...operationProgress, durationMs });
      operations.push(operationEvidence(operation, executors.get(operation)!, passedOutcome));
      continue;
    }
    const { error, ...continuation } = failed;
    await progress.publish({ type: "operation-failed", ...operationProgress, durationMs, error: errorToJourneyRunError(error), ...continuation });
    operations.push(operationEvidence(operation, executors.get(operation)!, failedOutcome(error), continuation));
    if (outcome.kind === "passed") outcome = failedOutcome(error);
    if (!continuation.continuedWith) break;
  }
  return Object.freeze({ outcome, operations: Object.freeze(operations) });
}

type FailedOperation = ContinuationEvidence & Readonly<{ error: unknown }>;

async function executeOperation(context: JourneyExecutionContext, session: JourneySession, operation: JourneyPlanOperation): Promise<FailedOperation | undefined> {
  context.signal?.throwIfAborted();
  await session.open(operation);
  context.signal?.throwIfAborted();
  if (operation.kind !== "transition") { await session.run(operation); return undefined; }
  const decision = await selectInputModality(operation, context);
  try {
    await session.run(operation, decision);
    return undefined;
  } catch (error) {
    if (!decision?.fallbacks?.length) throw error;
    const continuation = await session.continueWith(operation, decision, error);
    return continuation.kind === "continued" ? { error, continuedWith: continuation.materializationId } : { error, notContinued: continuation.reason };
  }
}

async function selectInputModality(
  operation: TransitionPlanOperation,
  context: JourneyExecutionContext
): Promise<InputModalityDecision | undefined> {
  if (operation.interaction.kind !== "input") return undefined;
  if (!context.inputMode.selectInputModality) {
    throw new Error(`Input mode ${context.inputMode.id} has no input modality selector for transition ${operation.transition.id}`);
  }
  // The selector chooses; the model defines what it chose.
  return declaredInputModalityDecision(operation, await context.inputMode.selectInputModality(operation, context), context.inputMode.id);
}

function emptyBatch(outcome: JourneyOutcome): ExecutionBatch {
  return Object.freeze({ outcome, operations: Object.freeze([]) });
}

function executionResult(context: JourneyExecutionContext, outcome: JourneyOutcome): ExecutionResult {
  return Object.freeze({ executionId: context.executionId, inputModeId: context.inputMode.id, outcome });
}

/** A plan whose entry opening instructions contradict each other never starts. */
function assertEntryOpenings(options: RunJourneyOptions): void {
  for (const operation of options.plan.operations) {
    const problem = openingProblem(operation);
    if (problem) throw new Error(problem);
  }
}

/** A plan with structurally invalid transition operations never starts. */
function assertTransitionOperations(options: RunJourneyOptions): void {
  const problem = planTransitionProblem(options.plan);
  if (problem) throw new Error(problem);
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
  outcome: JourneyOutcome,
  continuation: ContinuationEvidence = {}
): JourneyOperationEvidence {
  return Object.freeze({
    operationId: operation.id,
    ...(operation.source?.references ? { source: Object.freeze({ references: Object.freeze(Object.fromEntries(
      Object.entries(operation.source.references).map(([key, value]) => [key, typeof value === "string" ? value : Object.freeze([...value])])
    )) }) } : {}),
    operationKind: operation.kind,
    executor,
    outcome,
    ...continuation
  });
}
