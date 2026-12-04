import type { RuntimeObserver } from "@openuji/journey-plugin";
import { withDeadline } from "@openuji/journey-runner";
import type { SealableEvidenceStore } from "@openuji/journey-run-record/node";
import type { LoadedSuiteConfig } from "./config/load.js";
import type { LoadedPlugin } from "./plugins/loader.js";
import { pluginContext } from "./plugins/context.js";
import { createRuntimeObservable, type DeliveryWrapper, type RuntimeObservationFailure, type ScopedObservationSource } from "./runtime-observable.js";

type ActiveRuntimeObserver = Readonly<{
  componentId: string;
  scope: ScopedObservationSource;
  store: SealableEvidenceStore;
  close(): Promise<void>;
}>;

/** A late create or start the host no longer awaits; it is disposed of when it settles. */
type Compensation = Readonly<{ componentId: string; phase: "create" | "start"; settled(): boolean }>;

/** Each call starts only after every earlier call has settled, so close() never overlaps itself. */
function serialClose(observer: RuntimeObserver): () => Promise<void> {
  let tail: Promise<unknown> = Promise.resolve();
  return () => {
    const next = tail.then(() => observer.close());
    tail = next.catch(() => {});
    return next;
  };
}

/**
 * The host wires runtime observers with owned acquisitions and revocable subscriptions.
 * Late-created or late-started observers are compensated rather than leaked, and failed
 * observers have their subscriptions detached immediately without relying on `close()`.
 * Compensation still pending when diagnostics are written is recorded as unconfirmed disposal.
 */
export function runtimeObservers(loaded: LoadedSuiteConfig, recipes: readonly LoadedPlugin<"runtime-observer">[], createStore: (prefix: string) => SealableEvidenceStore, aroundDelivery?: DeliveryWrapper) {
  const timeoutMs = loaded.config.runtimeObserverTimeoutMs;
  const observable = createRuntimeObservable(timeoutMs, aroundDelivery);
  const active: ActiveRuntimeObserver[] = [];
  const stores: SealableEvidenceStore[] = [];
  const failures: RuntimeObservationFailure[] = [];
  const compensations: Compensation[] = [];

  const recordFailure = (observer: string, error: unknown) => failures.push({
    topic: "runtime-observer-lifecycle", source: "suite", observer,
    message: error instanceof Error ? error.message : String(error)
  });

  const closeBounded = async (componentId: string, close: () => Promise<void>) => {
    try {
      await withDeadline(close, { label: `${componentId} close`, timeoutMs });
    } catch (error) { recordFailure(componentId, error); }
  };

  /** Own a late acquisition: dispose of it once it settles, and keep its outcome. */
  const compensate = (componentId: string, phase: Compensation["phase"], disposal: Promise<void>) => {
    let done = false;
    compensations.push(Object.freeze({ componentId, phase, settled: () => done }));
    void disposal.catch((error: unknown) => recordFailure(componentId, error)).finally(() => { done = true; });
  };

  const unconfirmedDisposals = (): RuntimeObservationFailure[] => compensations
    .filter((compensation) => !compensation.settled())
    .map(({ componentId, phase }) => ({
      topic: "runtime-observer-lifecycle", source: "suite", observer: componentId,
      message: `${componentId} disposal unconfirmed: late ${phase} compensation has not settled`
    }));

  async function startOne(index: number, recipe: LoadedPlugin<"runtime-observer">): Promise<void> {
    const componentId = `runtimeObservers[${index}]`;
    const scope = observable.scopedSource();
    const store = createStore(`diagnostics/observer-${String(index + 1).padStart(2, "0")}`);
    stores.push(store);
    const detach = () => {
      scope.revoke();
      void store.seal();
    };

    const createPending = Promise.resolve().then(() =>
      recipe.create(undefined, pluginContext({ configPath: loaded.path, env: loaded.env, testId: "suite", componentId, artifacts: store.store }))
    );
    let observer: RuntimeObserver;
    try {
      observer = await withDeadline(() => createPending, { label: `${componentId} create`, timeoutMs });
    } catch (error) {
      detach();
      recordFailure(componentId, error);
      compensate(componentId, "create", createPending.then((late) => late.close(), () => {}));
      return;
    }

    const close = serialClose(observer);
    let startSettled = false;
    const markStartSettled = () => { startSettled = true; };
    const startPending = Promise.resolve().then(() => observer.start(scope.source));
    startPending.then(markStartSettled, markStartSettled);
    try {
      await withDeadline(() => startPending, { label: `${componentId} start`, timeoutMs });
      active.push(Object.freeze({ componentId, scope, store, close }));
    } catch (error) {
      const pendingAtFailure = !startSettled;
      detach();
      recordFailure(componentId, error);
      await closeBounded(componentId, close);
      // A start still pending when it failed may settle after/during close; close again however it settles.
      if (pendingAtFailure) compensate(componentId, "start", startPending.then(close, close));
    }
  }

  return {
    observable,
    get files() { return stores.flatMap((entry) => entry.store.files); },
    async start() {
      for (const [index, recipe] of recipes.entries()) await startOne(index, recipe);
    },
    async close() {
      try {
        for (const entry of [...active].reverse()) {
          entry.scope.revoke();
          await closeBounded(entry.componentId, entry.close);
          void entry.store.seal();
        }
        const all = [...failures, ...unconfirmedDisposals(), ...observable.failures];
        if (all.length) {
          const diagnostics = createStore("diagnostics");
          stores.push(diagnostics);
          // The workspace owns completion and storage failures under its evidence-drain deadline.
          void diagnostics.store.write({ name: "errors.json", data: JSON.stringify(all, null, 2), contentType: "application/json" });
          void diagnostics.seal();
        }
      } finally {
        for (const store of stores) void store.seal();
        observable.close();
      }
    }
  };
}
