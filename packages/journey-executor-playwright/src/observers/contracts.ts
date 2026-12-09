import type { JourneyInputAction } from "@openuji/journey-core";
import type {
  ActivationBackedInputModalityDecision,
  ActivationBackedTransitionPlanOperation,
  ControlFlowPlanOperation,
  JourneyExecutionDescriptor,
  MaterializationOnlyInputModalityDecision,
  MaterializationOnlyTransitionPlanOperation,
  StatePlanOperation,
  TransitionPlanOperation
} from "@openuji/journey-runner";
import type { PlaywrightObservationLocator, PlaywrightObservationPage, PlaywrightTargetFocusStatus } from "./capabilities.js";

export type PlaywrightObserverExecutionStartedInput = {
  readonly execution: JourneyExecutionDescriptor;
};

export type PlaywrightOperationObservation =
  | {
      readonly stage: "state-asserted";
      readonly execution: JourneyExecutionDescriptor;
      readonly operation: StatePlanOperation;
      readonly page: PlaywrightObservationPage;
      readonly locator: PlaywrightObservationLocator;
      readonly expectedMatchCount: number;
      /** Read-only check whether the focused object is (or is inside) the element that actually performed `operationId`. */
      readonly targetFocus?: (operationId: string) => Promise<PlaywrightTargetFocusStatus>;
      /** Per-invocation abort signal; aborted if this observation times out or execution is cancelled. */
      readonly signal?: AbortSignal;
    }
  | {
      /** An activation-backed transition is about to be performed; `locator` is its Command's bound object. */
      readonly stage: "transition-ready";
      readonly execution: JourneyExecutionDescriptor;
      readonly operation: ActivationBackedTransitionPlanOperation;
      readonly page: PlaywrightObservationPage;
      readonly locator: PlaywrightObservationLocator;
      readonly expectedMatchCount: 1;
      readonly decision: ActivationBackedInputModalityDecision;
      /** Per-invocation abort signal; aborted if this observation times out or execution is cancelled. */
      readonly signal?: AbortSignal;
    }
  | {
      /**
       * A transition without Command activation is about to be performed through its selected materialization. It
       * has no Command, so there is no bound object to observe.
       */
      readonly stage: "transition-ready";
      readonly execution: JourneyExecutionDescriptor;
      readonly operation: MaterializationOnlyTransitionPlanOperation;
      readonly page: PlaywrightObservationPage;
      readonly decision: MaterializationOnlyInputModalityDecision;
      /** Per-invocation abort signal; aborted if this observation times out or execution is cancelled. */
      readonly signal?: AbortSignal;
    }
  | {
      /** A no-input transition completed without resolving a UI target. */
      readonly stage: "transition-completed";
      readonly execution: JourneyExecutionDescriptor;
      readonly operation: TransitionPlanOperation;
      readonly signal?: AbortSignal;
    }
  | {
      readonly stage: "control-flow-recorded";
      readonly execution: JourneyExecutionDescriptor;
      readonly operation: ControlFlowPlanOperation;
      readonly signal?: AbortSignal;
    };

export type PlaywrightExecutionObserver = {
  readonly name: string;
  readonly version?: string;
  onExecutionStarted?(
    input: PlaywrightObserverExecutionStartedInput
  ): Promise<void> | void;
  onAction?(action: JourneyInputAction): Promise<void> | void;
  observeOperation?(observation: PlaywrightOperationObservation): Promise<void> | void;
};

/**
 * @deprecated Use PlaywrightExecutionObserver.
 */
export type PlaywrightJourneyObserver = PlaywrightExecutionObserver;
