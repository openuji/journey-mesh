import type { JourneyInputAction } from "@openuji/journey-core";
import {
  dispatchObservers,
  type InvocationGuard,
  type JourneyExecutionContext,
  type JourneyExecutionDescriptor
} from "@openuji/journey-runner";

import type {
  PlaywrightExecutionObserver,
  PlaywrightOperationObservation
} from "./contracts.js";

import { observationCapabilities } from "./capabilities.js";
import type { Page, Locator } from "playwright";

type DispatcherContext = Pick<
  JourneyExecutionContext,
  "externalSignal" | "observerTimeoutMs" | "reportObserverError" | "reportSessionIntegrityError" | "withoutExecutionTimer"
>;

export class PlaywrightObserverDispatcher {
  private readonly disabled = new Set<PlaywrightExecutionObserver>();

  constructor(
    private readonly observers: readonly PlaywrightExecutionObserver[],
    private readonly execution: JourneyExecutionDescriptor,
    private readonly context?: DispatcherContext
  ) {}

  async executionStarted(): Promise<void> {
    await dispatchObservers(
      this.observers,
      (observer) => observer.onExecutionStarted?.({ execution: this.execution }),
      {
        hook: "onExecutionStarted",
        signal: this.context?.externalSignal,
        timeoutMs: this.context?.observerTimeoutMs,
        reportError: this.context?.reportObserverError,
        reportSessionIntegrityError: this.context?.reportSessionIntegrityError,
        withoutExecutionTimer: this.context?.withoutExecutionTimer,
        disabled: this.disabled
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
        ...(action.status === "failed" ? {} : { signal: this.context?.externalSignal }),
        timeoutMs: this.context?.observerTimeoutMs,
        reportError: this.context?.reportObserverError,
        reportSessionIntegrityError: this.context?.reportSessionIntegrityError,
        withoutExecutionTimer: this.context?.withoutExecutionTimer,
        disabled: this.disabled
      }
    );
  }

  async observe(observation: NativeObservation): Promise<void> {
    await dispatchObservers(
      this.observers,
      (observer, guard) => observer.observeOperation?.(scopedObservation(observation, guard)),
      {
        hook: `observeOperation:${observation.stage}`,
        signal: this.context?.externalSignal,
        timeoutMs: this.context?.observerTimeoutMs,
        reportError: this.context?.reportObserverError,
        reportSessionIntegrityError: this.context?.reportSessionIntegrityError,
        withoutExecutionTimer: this.context?.withoutExecutionTimer,
        disabled: this.disabled
      }
    );
  }
}

type NativeObservation = PlaywrightOperationObservation extends infer O
  ? O extends { page: unknown } ? Omit<O, "page" | "locator"> & { page: Page; locator: Locator } : O : never;

function scopedObservation(
  observation: NativeObservation,
  guard: InvocationGuard
): PlaywrightOperationObservation {
  if ("page" in observation) {
    return Object.freeze({
      ...observation,
      ...observationCapabilities(observation.page, observation.locator, guard),
      signal: guard.signal
    });
  }
  return Object.freeze({ ...observation, signal: guard.signal });
}
