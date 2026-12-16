export {
  componentDescriptor,
  executionDescriptor,
  inputModeDescriptor
} from "./observers/contracts.js";
export { dispatchObservers } from "./observers/dispatch.js";
export { createObserverQuarantine } from "./observers/quarantine.js";
export {
  createInvocationGuard,
  guardObject,
  ObservationRevokedError,
  ObserverSessionIntegrityError
} from "./observers/invocation-guard.js";
export { createFunctionalBudget } from "./clock.js";
export { abortable, maxTimeoutMs, timeoutError, withDeadline } from "./deadlines.js";
export { errorToJourneyRunError } from "./errors.js";
export { withJourneySession } from "./journey-session.js";
export { defaultCleanupTimeoutMs, defaultObserverTimeoutMs, runJourney } from "./run-journey.js";
export { defaultProgressTimeoutMs } from "./progress/progress-dispatcher.js";
export { routedExecutor } from "./executors/routed-executor.js";
export { withAcquisitionScope, withResourceScope } from "./resource-scope.js";
export type { LateCompensationFailure, ResourceOwner, ResourceScope, ResourceScopeOptions, ResourceScopeSettlement } from "./resource-scope.js";
export { touchpointExecutor } from "./executors/touchpoint-executor.js";
export { executionPassed } from "./results/outcomes.js";
export { runResultPassed } from "./results/build-result.js";
export { declaredInputModalityDecision, declaredMovementModalities, fallbackDecisions, selectDeclaredDecision } from "./input-modes/declared-decision.js";
export { attemptOf, TransitionAttemptError } from "./executors/attempt.js";
export type { TransitionAttempt } from "./executors/attempt.js";
export { authorizeContinuation } from "./continuation.js";
export type { Continuation, ContinuationAuthorization } from "./continuation.js";
export { fallbackLabel, planTransitionProblem } from "./transition-operation.js";

export type {
  AccessibleFeature,
  ControlFlowPlanOperation,
  EntryBindingRef,
  EntryTarget,
  GraphVertexRef,
  InputModalityDecision,
  JourneyEntryRef,
  JourneyOperationSource,
  JourneyPlan,
  JourneyPlanOperation,
  JourneyPlanOperationBase,
  JourneyPlanOperationKind,
  JourneyPlanSource,
  JourneySourceReferences,
  JourneySourceReferenceValue,
  JourneyStep,
  LabeledRef,
  MovementModalities,
  RequiredMovement,
  ResolvedPathStep,
  ResolvedAccessibleLocator,
  ResolvedArtifact,
  ResolvedEffect,
  ResolvedInputModality,
  ResolvedInputModalityProfile,
  ResolvedObservationBinding,
  ResolvedStateObservation,
  ResolvedStateObservationTarget,
  ResolvedSurfaceInstanceResolver,
  ResolvedTransitionObservation,
  StatePlanOperation,
  TransitionInputInteraction,
  TransitionInteraction,
  TransitionPlanOperation
} from "@journey-mesh/execution-model";
export type { JourneyDiagnosticDelivery } from "./diagnostics.js";
export type { FunctionalBudget, FunctionalBudgetOptions } from "./clock.js";
export type { DeadlineOptions } from "./deadlines.js";
export type { JourneyRunError } from "./errors.js";
export type { NamedObserver, ObserverDispatchOptions, ObserverDispatchPolicy } from "./observers/dispatch.js";
export type { ObserverQuarantine } from "./observers/quarantine.js";
export type { GuardObjectOptions, InvocationGuard } from "./observers/invocation-guard.js";
export type {
  ExecutorSessionContext,
  JourneyExecutor,
  JourneyExecutorSession,
  JourneyExecutorSessionInput,
  JourneyExecutionContext,
  JourneyInputMode,
  JourneySessionContext
} from "./executors/contracts.js";
export type { JourneyTouchpointExecutors } from "./executors/touchpoint-executor.js";
export type { JourneySession, JourneySessionOptions, SettledJourneySession } from "./journey-session.js";
export type { RunJourneyOptions } from "./run-journey.js";
export type {
  JourneyComponentDescriptor,
  JourneyExecutionDescriptor,
  JourneyObserver,
  JourneyObserverExecutionCompletedInput,
  JourneyObserverExecutionStartedInput,
  JourneyObserverRunCompletedInput,
  JourneyObserverRunStartedInput,
  JourneyInputModeDescriptor
} from "./observers/contracts.js";
export type {
  JourneyProgressEvent,
  JourneyProgressSink
} from "./progress/contracts.js";
export type {
  JourneyEffectVerificationInput,
  JourneyEnvironment,
  JourneyEnvironmentTeardownInput
} from "./environment/contracts.js";
export { declaredEffectIds } from "./environment/effects.js";
export type {
  ContinuationEvidence,
  ExecutionResult,
  JourneyExecutionEvidence,
  JourneyOperationEvidence,
  JourneyOutcome,
  JourneyInputModeAssessment,
  ResourceDisposition,
  RunResult
} from "./results/contracts.js";

export type JsonPrimitive = string | number | boolean | null;
export type JsonObject = { [key: string]: JsonValue };
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
