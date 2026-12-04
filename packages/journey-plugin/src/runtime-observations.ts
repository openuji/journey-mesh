import type { Immutable } from "@openuji/journey-core";
import { knownFields, oneOf, plainObject } from "./contract-parsers.js";
import { contract, type Contract } from "./plugins.js";

export type RuntimeObservation<T> = Readonly<{ topic: string; source: string; timestamp: string; value: Immutable<T> }>;
export type ObservationPublisher = {
  /**
   * Await bounded delivery before the producer proceeds, including resource disposal. The host stamps
   * the source and caps every subscriber's deadline. Concurrent events share a busy subscriber's
   * active delivery; failed subscribers are disabled. Delivery is excluded from functional time.
   * With no subscribers, publishing does nothing.
   */
  publish<T>(topic: Contract<T>, value: T): Promise<void>;
};
/** The only port a runtime observer receives: it can subscribe, never publish or close the run's observable. */
export type RuntimeObservationSource = {
  /** `timeoutMs` is a request; the host never waits longer than the suite's `runtimeObserverTimeoutMs`. */
  subscribe<T>(topic: Contract<T>, observe: (event: RuntimeObservation<T>, signal: AbortSignal) => Promise<void> | void,
    options: Readonly<{ name: string; timeoutMs?: number }>): () => void;
};

/**
 * Published by the host for every service a run starts, under the source `services.<key>`.
 * `failed` ends whichever of starting or releasing was under way.
 */
export type ServiceLifecycleObservation = Readonly<{ phase: "starting" | "ready" | "failed" | "releasing" | "released" }>;
const serviceLifecyclePhase = oneOf(["starting", "ready", "failed", "releasing", "released"] as const, "serviceLifecycle.phase");
function parseServiceLifecycle(value: unknown): ServiceLifecycleObservation {
  const record = plainObject(value, "serviceLifecycle");
  knownFields(record, ["phase"], "serviceLifecycle");
  return Object.freeze({ phase: serviceLifecyclePhase(record.phase) });
}
export const serviceLifecycle = contract<ServiceLifecycleObservation>("@openuji/service-lifecycle/v1", parseServiceLifecycle);

/** Capture infrastructure evidence and report progress, independently of journey assessment and policy observers. */
export type RuntimeObserver = {
  start(source: RuntimeObservationSource): Promise<void> | void;
  /**
   * Release what `start()` acquired. The host may call it while `start()` is still pending (after a start
   * failure or timeout) and again once a late `start()` settles; calls never overlap, because each one
   * begins only after the previous one has settled.
   */
  close(): Promise<void> | void;
};
