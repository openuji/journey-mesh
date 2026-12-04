import { immutableSnapshot } from "@openuji/journey-core";
import { withDeadline, type JourneyDiagnosticDelivery, type FunctionalBudget } from "@openuji/journey-runner";
import { assertContract, type Contract, type ObservationPublisher, type RuntimeObservation, type RuntimeObservationSource } from "@openuji/journey-plugin";

export type RuntimeObservationFailure = Readonly<{ topic: string; source: string; observer: string; message: string }>;
export type ScopedObservationSource = Readonly<{
  source: RuntimeObservationSource;
  /** Detach subscriptions, abort active delivery and reject future registrations. */
  revoke(): void;
}>;
/** Host-only. Plugins receive a publisher or the subscribe-only source. */
export type RuntimeObservable = JourneyDiagnosticDelivery & Readonly<{
  source: RuntimeObservationSource;
  scopedSource(): ScopedObservationSource;
  publisher(source: string): ObservationPublisher;
  readonly failures: readonly RuntimeObservationFailure[];
  close(): void;
}>;

type Subscription = Readonly<{
  topic: string;
  parse: (value: unknown) => unknown;
  deliver(event: RuntimeObservation<unknown>, publisherParse: (value: unknown) => unknown): Promise<void>;
  close(): void;
}>;

type SubscriptionInput = Readonly<{
  topic: string; name: string; timeoutMs: number; capped: boolean;
  parse: (value: unknown) => unknown;
  observe: (event: RuntimeObservation<unknown>, signal: AbortSignal) => Promise<void> | void;
  remove(subscription: Subscription): void;
  report(failure: RuntimeObservationFailure): void;
}>;

function runtimeSubscription(input: SubscriptionInput): Subscription {
  let delivery: AbortController | undefined;
  let active = true;
  let pending: Promise<void> | undefined;
  const disable = (reason: unknown) => {
    active = false;
    input.remove(subscription);
    delivery?.abort(reason);
  };
  const close = () => disable(new Error("Runtime observation subscription revoked"));
  const subscription: Subscription = Object.freeze({
    topic: input.topic,
    parse: input.parse,
    close,
    deliver(event, publisherParse) {
      if (!active) return Promise.resolve();
      // Best-effort concurrent events share the current delivery; callbacks never overlap.
      pending ??= Promise.resolve().then(() => {
        if (!active) return;
        const delivered = input.parse === publisherParse
          ? event
          : immutableSnapshot({ ...event, value: input.parse(event.value) });
        const controller = new AbortController();
        delivery = controller;
        return withDeadline(
          () => input.observe(delivered, controller.signal),
          { label: "Observation", timeoutMs: input.timeoutMs, signal: controller.signal }
        );
      }).catch((error: unknown) => {
        if (!active) return;
        input.report({ topic: input.topic, source: event.source, observer: input.name, message: deliveryFailure(input, error) });
        disable(error);
      }).finally(() => { delivery = undefined; pending = undefined; });
      return pending;
    }
  });
  return subscription;
}

function deliveryFailure(input: SubscriptionInput, error: unknown): string {
  if (error instanceof Error && error.name === "TimeoutError") {
    const limit = input.capped ? `the suite's runtimeObserverTimeoutMs of ${input.timeoutMs}ms` : `${input.timeoutMs}ms`;
    return `Observation exceeded ${limit}`;
  }
  return error instanceof Error ? error.message : String(error);
}

function scopedSource(source: RuntimeObservationSource): ScopedObservationSource {
  let revoked = false;
  const unsubscribes = new Set<() => void>();
  return Object.freeze({
    source: Object.freeze({
      subscribe<T>(topic: Contract<T>, observe: (event: RuntimeObservation<T>, signal: AbortSignal) => Promise<void> | void,
        options: Readonly<{ name: string; timeoutMs?: number }>) {
        if (revoked) throw new Error("Runtime observer subscription source is revoked");
        const unsubscribe = source.subscribe(topic, observe, options);
        const detach = () => { unsubscribes.delete(detach); unsubscribe(); };
        unsubscribes.add(detach);
        return detach;
      }
    }),
    revoke() {
      revoked = true;
      for (const detach of [...unsubscribes]) detach();
    }
  });
}

/** Awaited, bounded diagnostics; busy subscriptions coalesce events and failures disable delivery. */
export function createRuntimeObservable(maxDeliveryMs: number): RuntimeObservable {
  if (!Number.isFinite(maxDeliveryMs) || maxDeliveryMs <= 0) throw new Error("Observation deadline must be positive");
  const subscriptions = new Set<Subscription>();
  const failures: RuntimeObservationFailure[] = [];
  let closed = false;
  let outsideBudget: FunctionalBudget["withoutBudget"] = async (work) => work();
  const source: RuntimeObservationSource = Object.freeze({
    subscribe<T>(topic: Contract<T>, observe: (event: RuntimeObservation<T>, signal: AbortSignal) => Promise<void> | void,
      options: Readonly<{ name: string; timeoutMs?: number }>) {
      if (closed) throw new Error("Runtime observable is closed");
      const validTopic = assertContract(topic, "Runtime observation topic");
      const requested = options.timeoutMs ?? maxDeliveryMs;
      if (!Number.isFinite(requested) || requested <= 0) throw new Error("Observation timeout must be positive");
      const subscription = runtimeSubscription({ topic: validTopic.id, parse: validTopic.parse, name: options.name, timeoutMs: Math.min(requested, maxDeliveryMs),
        capped: requested > maxDeliveryMs, observe: observe as SubscriptionInput["observe"],
        remove: (entry) => { subscriptions.delete(entry); }, report: (failure) => { failures.push(Object.freeze(failure)); } });
      subscriptions.add(subscription);
      return subscription.close;
    }
  });
  return Object.freeze({
    source,
    scopedSource() { return scopedSource(source); },
    async duringExecution<T>(withoutBudget: FunctionalBudget["withoutBudget"], execute: () => Promise<T>): Promise<T> {
      const previous = outsideBudget;
      outsideBudget = withoutBudget;
      try { return await execute(); }
      finally { outsideBudget = previous; }
    },
    publisher(name: string): ObservationPublisher {
      return Object.freeze({
        publish<T>(topic: Contract<T>, value: T): Promise<void> {
          return outsideBudget(async () => {
            if (closed) return;
            let validTopic: Contract<unknown>;
            try { validTopic = assertContract(topic, "Runtime observation topic"); }
            catch (error) {
              failures.push(Object.freeze({ topic: String((topic as { id?: unknown } | null)?.id ?? "unknown"), source: name, observer: "publisher", message: `Invalid observation topic: ${error instanceof Error ? error.message : String(error)}` }));
              return;
            }
            const listeners = [...subscriptions].filter((subscription) => subscription.topic === validTopic.id);
            if (!listeners.length) return;
            let event: RuntimeObservation<unknown>;
            try {
              const parsed = validTopic.parse(value);
              event = immutableSnapshot({ topic: validTopic.id, source: name, timestamp: new Date().toISOString(), value: parsed });
            } catch (error) {
              failures.push(Object.freeze({ topic: validTopic.id, source: name, observer: "publisher", message: `Invalid observation: ${error instanceof Error ? error.message : String(error)}` }));
              return;
            }
            await Promise.all(listeners.map((subscription) => subscription.deliver(event, validTopic.parse)));
          });
        }
      });
    },
    get failures() { return Object.freeze([...failures]); },
    close() {
      closed = true;
      for (const subscription of [...subscriptions]) subscription.close();
    }
  });
}
