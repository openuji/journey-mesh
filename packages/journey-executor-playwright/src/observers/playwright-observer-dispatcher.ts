import type { JourneyInputAction } from "@openuji/journey-core";
import {
  dispatchObservers,
  type InvocationGuard,
  type JourneyExecutionDescriptor,
  type ObserverDispatchPolicy
} from "@openuji/journey-runner";

import type {
  PlaywrightExecutionObserver,
  PlaywrightOperationObservation
} from "./contracts.js";

import type { PlaywrightObservationLocator } from "./capabilities.js";
import { observationCapabilities, scopedTargetFocus } from "./capabilities.js";
import type { Page, Locator } from "playwright";

/** Delivers one execution's Playwright observations under the run's observer policy. */
export class PlaywrightObserverDispatcher {
  constructor(
    private readonly observers: readonly PlaywrightExecutionObserver[],
    private readonly execution: JourneyExecutionDescriptor,
    private readonly policy: ObserverDispatchPolicy = {}
  ) {}

  async executionStarted(): Promise<void> {
    await dispatchObservers(
      this.observers,
      (observer) => observer.onExecutionStarted?.({ execution: this.execution }),
      { ...this.policy, hook: "onExecutionStarted" }
    );
  }

  async action(action: JourneyInputAction): Promise<void> {
    const frozen = Object.freeze({ ...action });
    await dispatchObservers(
      this.observers,
      (observer) => observer.onAction?.(frozen),
      {
        ...this.policy,
        hook: "onAction",
        // Keep failed-action delivery decoupled from cancellation so it cannot mask the primary action failure.
        ...(action.status === "failed" ? { signal: undefined } : {})
      }
    );
  }

  async observe(observation: NativeObservation): Promise<void> {
    await dispatchObservers(
      this.observers,
      (observer, guard) => observer.observeOperation?.(scopedObservation(observation, guard)),
      { ...this.policy, hook: `observeOperation:${observation.stage}` }
    );
  }
}

type NativeObservation = PlaywrightOperationObservation extends infer O
  ? O extends { page: unknown }
    ? Omit<O, "page" | "locator"> & { page: Page } & (O extends { locator: PlaywrightObservationLocator } ? { locator: Locator } : { locator?: never })
    : O
  : never;

function scopedObservation(
  observation: NativeObservation,
  guard: InvocationGuard
): PlaywrightOperationObservation {
  if ("page" in observation) {
    const targetFocus = "targetFocus" in observation && observation.targetFocus
      ? { targetFocus: scopedTargetFocus(observation.targetFocus, guard) }
      : {};
    const capabilities = observation.locator
      ? observationCapabilities(observation.page, observation.locator, guard)
      : { page: observationCapabilities(observation.page, undefined, guard).page };
    return Object.freeze({
      ...observation,
      ...capabilities,
      ...targetFocus,
      signal: guard.signal
    }) as PlaywrightOperationObservation;
  }
  return Object.freeze({ ...observation, signal: guard.signal });
}
