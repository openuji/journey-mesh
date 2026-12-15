import type {
  ControlFlowPlanOperation,
  EntryTarget,
  InputModalityDecision,
  JourneyPlan,
  JourneyPlanOperation,
  JourneyStep,
  MovementModalities,
  RequiredMovement,
  ResolvedTransitionMaterialization,
  StatePlanOperation,
  TransitionPlanOperation
} from "@journey-mesh/execution-model";
import type { JourneyComponentDescriptor } from "../observers/contracts.js";
import type { ObserverDispatchPolicy } from "../observers/dispatch.js";
import type { ResourceOwner } from "../resource-scope.js";

/** Runner-owned context. Automation handles stay inside executor executions. */
export type JourneyExecutionContext = {
  readonly runId: string;
  readonly executionId: string;
  readonly inputMode: JourneyInputMode;
  readonly plan: JourneyPlan;
  /** Functional cancellation during execution. Teardown gets the signal for its own cleanup window. */
  readonly signal?: AbortSignal;
  /**
   * The run's observer policy: pass it to `dispatchObservers` as `{ ...observerDispatch, hook }`.
   * It carries the external cancellation signal (never the functional budget), the per-hook deadline,
   * the run's observer quarantine, error reporting, and the clock pause for observation.
   */
  readonly observerDispatch?: ObserverDispatchPolicy;
};

/** What one session is given. There is no plan while materialisations are prepared: the operations are completed one by one. */
export type JourneySessionContext = Omit<JourneyExecutionContext, "plan"> & { readonly plan?: JourneyPlan };

/** @deprecated Use JourneySessionContext. */
export type ExecutorSessionContext = JourneySessionContext;

/**
 * Runtime-neutral boundary implemented by browser, native, or other executors.
 * Each input mode receives a new execution; executor factories may be reused.
 */
export type JourneyExecutor = {
  readonly name: string;
  readonly version?: string;
  /**
   * Describe the child before setup; may reject unsupported model targets or unperformable
   * operations without allocating handles.
   */
  describeOperation?(operation: JourneyPlanOperation): JourneyComponentDescriptor;
  /**
   * Validate that this executor can perform `operation` under the selected `decision`, before
   * allocating resources (preflight) or sending input (runtime). Always receives the original
   * immutable plan operation unchanged.
   */
  validateTransitionDecision?(
    operation: TransitionPlanOperation,
    decision: InputModalityDecision
  ): void;
  /**
   * Fail-closed capability determination: whether this executor can verify the physical starting
   * requirements of `materialization` before dispatching input. Not evidence that the starting
   * context currently holds; `performTransition` must verify those requirements immediately before
   * dispatching input. Omitted means false.
   */
  establishesStart?(
    operation: TransitionPlanOperation,
    materialization: ResolvedTransitionMaterialization
  ): boolean;
  /** Allocates nothing: acquisition begins in start and operations, owned by `input.resources`. */
  createSession(input: JourneyExecutorSessionInput): JourneyExecutorSession;
};

export type JourneyExecutorSessionInput = {
  readonly context: JourneySessionContext;
  /** The input mode's resource scope: register what the session allocates; it is disposed in reverse. */
  readonly resources: ResourceOwner;
};

/**
 * start may allocate runtime resources. The scope calls close exactly once, after a partially
 * failed or abandoned start too, within its own cleanup window. Operations arrive in plan order.
 * A missing decision denotes a transition with no declared input; it must not be replaced with a
 * default UI action. A failed transition reports what was observed of the attempt by rejecting with a
 * TransitionAttemptError when its decision has `fallbacks`. Shared fixtures and service effect verification can be supplied through the
 * runner's environment hooks.
 */
export type JourneyExecutorSession = {
  start(): Promise<void> | void;
  openEntry(operation: EntryTarget): Promise<void> | void;
  assertState(operation: StatePlanOperation): Promise<void> | void;
  /** Check a State that was asserted before once more, without publishing an observation. Without this, no run continues after a failure. */
  confirmState?(operation: StatePlanOperation): Promise<void> | void;
  performTransition(
    operation: TransitionPlanOperation,
    decision?: InputModalityDecision
  ): Promise<void> | void;
  recordControlFlow(operation: ControlFlowPlanOperation): Promise<void> | void;
  close?(): Promise<void> | void;
};

export type JourneyInputMode = {
  id: string;
  label?: string;
  /** A false result excludes the input mode in preflight; no execution is started. */
  appliesTo?(
    operation: JourneyStep,
    context: JourneySessionContext
  ): Promise<boolean> | boolean;
  /** Required when a transition declares `operation.interaction.kind === "input"`. */
  selectInputModality?(
    operation: TransitionPlanOperation,
    context: JourneySessionContext
  ): Promise<InputModalityDecision> | InputModalityDecision;
  /**
   * Choose the intended modality and permitted fallback modalities from `availableModalities`
   * before materializations exist, applying the same preference and constraint policy as `selectInputModality`.
   */
  selectModalities?(
    movement: RequiredMovement,
    availableModalities: readonly string[],
    context: JourneySessionContext
  ): Promise<MovementModalities> | MovementModalities;
};
