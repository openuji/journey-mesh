import type { RuntimeObserver } from "@openuji/journey-plugin";
import { withDeadline } from "@openuji/journey-runner";
import type { SealableEvidenceStore } from "@openuji/journey-run-record/node";
import type { LoadedSuiteConfig } from "./config/load.js";
import type { LoadedPlugin } from "./plugins/loader.js";
import { pluginContext } from "./plugins/context.js";
import { createRuntimeObservable, type RuntimeObservationFailure, type ScopedObservationSource } from "./runtime-observable.js";

type ActiveRuntimeObserver = Readonly<{
  componentId: string;
  observer: RuntimeObserver;
  scope: ScopedObservationSource;
  store: SealableEvidenceStore;
  closeOnce(): Promise<void>;
}>;

/**
 * The host wires runtime observers with owned acquisitions and revocable subscriptions.
 * Late-created or late-started observers are compensated rather than leaked, and failed
 * observers have their subscriptions detached immediately without relying on `close()`.
 */
export function runtimeObservers(loaded: LoadedSuiteConfig, recipes: readonly LoadedPlugin<"runtime-observer">[], createStore: (prefix: string) => SealableEvidenceStore) {
  const timeoutMs = loaded.config.runtimeObserverTimeoutMs;
  const observable = createRuntimeObservable(timeoutMs);
  const active: ActiveRuntimeObserver[] = [];
  const stores: SealableEvidenceStore[] = [];
  const failures: RuntimeObservationFailure[] = [];

  const recordFailure = (observer: string, error: unknown) => failures.push({
    topic: "runtime-observer-lifecycle", source: "suite", observer,
    message: error instanceof Error ? error.message : String(error)
  });

  const closeBounded = async (componentId: string, observer: RuntimeObserver) => {
    try {
      await withDeadline(() => observer.close(), { label: `${componentId} close`, timeoutMs });
    } catch (error) { recordFailure(componentId, error); }
  };

  async function startOne(index: number, recipe: LoadedPlugin<"runtime-observer">): Promise<void> {
    const componentId = `runtimeObservers[${index}]`;
    const scope = observable.scopedSource();
    const store = createStore(`diagnostics/observer-${String(index + 1).padStart(2, "0")}`);
    stores.push(store);

    const createPending = Promise.resolve().then(() =>
      recipe.create(undefined, pluginContext({ configPath: loaded.path, env: loaded.env, testId: "suite", componentId, artifacts: store.store }))
    );
    let createTimedOut = false;
    void createPending.then(
      async (lateObserver) => {
        if (!createTimedOut) return;
        scope.revoke();
        void store.seal();
        await closeBounded(componentId, lateObserver);
      },
      () => {}
    );

    let observer: RuntimeObserver;
    try {
      observer = await withDeadline(() => createPending, { label: `${componentId} create`, timeoutMs });
    } catch (error) {
      createTimedOut = true;
      scope.revoke();
      void store.seal();
      recordFailure(componentId, error);
      return;
    }

    let closed = false;
    const closeOnce = async () => {
      if (closed) return;
      closed = true;
      await closeBounded(componentId, observer);
    };

    const startPending = Promise.resolve().then(() => observer.start(scope.source));
    let startFailed = false;
    void startPending.then(
      async () => {
        if (!startFailed) return;
        scope.revoke();
        void store.seal();
        await closeBounded(componentId, observer);
      },
      () => {}
    );

    try {
      await withDeadline(() => startPending, { label: `${componentId} start`, timeoutMs });
      active.push(Object.freeze({ componentId, observer, scope, store, closeOnce }));
    } catch (error) {
      startFailed = true;
      scope.revoke();
      void store.seal();
      recordFailure(componentId, error);
      await closeOnce();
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
          await entry.closeOnce();
          void entry.store.seal();
        }
        const all = [...failures, ...observable.failures];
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
