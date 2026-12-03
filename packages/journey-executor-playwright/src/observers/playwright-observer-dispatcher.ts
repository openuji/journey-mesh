import type { JourneyInputAction } from "@openuji/journey-core";
import {
  dispatchObservers,
  type JourneyExecutionContext,
  type JourneyExecutionDescriptor
} from "@openuji/journey-runner";

import type {
  PlaywrightExecutionObserver,
  PlaywrightOperationObservation
} from "./contracts.js";

export class PlaywrightObserverDispatcher {
  constructor(
    private readonly observers: readonly PlaywrightExecutionObserver[],
    private readonly execution: JourneyExecutionDescriptor,
    private readonly context?: Pick<JourneyExecutionContext, "signal" | "observerTimeoutMs" | "reportObserverError">
  ) {}

  async executionStarted(): Promise<void> {
    await dispatchObservers(
      this.observers,
      (observer) => observer.onExecutionStarted?.({ execution: this.execution }),
      {
        hook: "onExecutionStarted",
        signal: this.context?.signal,
        timeoutMs: this.context?.observerTimeoutMs,
        reportError: this.context?.reportObserverError
      }
    );
  }

  async action(action: JourneyInputAction): Promise<void> {
    const frozen = Object.freeze({ ...action });
    await dispatchObservers(
      this.observers,
      (observer) => observer.onAction?.(frozen),
      {
        hook: "onAction",
        // Keep failed-action delivery decoupled from cancellation so it cannot mask the primary action failure.
        ...(action.status === "failed" ? {} : { signal: this.context?.signal }),
        timeoutMs: this.context?.observerTimeoutMs,
        reportError: this.context?.reportObserverError
      }
    );
  }

  async observe(observation: PlaywrightOperationObservation): Promise<void> {
    await dispatchObservers(
      this.observers,
      (observer) => observer.observeOperation?.(observation),
      {
        hook: `observeOperation:${observation.stage}`,
        signal: this.context?.signal,
        timeoutMs: this.context?.observerTimeoutMs,
        reportError: this.context?.reportObserverError
      }
    );
  }
}
