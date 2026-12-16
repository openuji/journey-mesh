import type { JourneyInputAction } from "@journey-mesh/core";
import type {
  ControlFlowPlanOperation,
  InputModalityDecision,
  JourneyExecutionDescriptor,
  StatePlanOperation,
  TransitionPlanOperation
} from "@journey-mesh/runner";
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
  | ({
      readonly stage: "transition-ready";
      readonly execution: JourneyExecutionDescriptor;
      readonly operation: TransitionPlanOperation;
      readonly page: PlaywrightObservationPage;
      readonly decision: InputModalityDecision;
      /** Per-invocation abort signal; aborted if this observation times out or execution is cancelled. */
      readonly signal?: AbortSignal;
    } & (
      | {
          /** Present when `operation.observation` declares an observable Surface for this transition. */
          readonly locator: PlaywrightObservationLocator;
          readonly expectedMatchCount: 1;
        }
      | { readonly locator?: never; readonly expectedMatchCount?: never }
    ))
  | {
      /** A transition that was ready before is tried once more, through a fallback. */
      readonly stage: "transition-continued";
      readonly execution: JourneyExecutionDescriptor;
      readonly operation: TransitionPlanOperation;
      readonly decision: InputModalityDecision;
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
