import type { JourneyArtifactStore, RuntimeObserver } from "@openuji/journey-plugin";
import { withDeadline } from "@openuji/journey-runner";
import { fileEvidenceStore } from "@openuji/journey-run-record/node";
import type { LoadedSuiteConfig } from "./config/load.js";
import type { LoadedPlugin } from "./plugins/loader.js";
import { pluginContext } from "./plugins/context.js";
import { createRuntimeObservable, type RuntimeObservationFailure } from "./runtime-observable.js";

/** The host wires observers; neither topic payloads nor collector implementations are inspected here. */
export function runtimeObservers(loaded: LoadedSuiteConfig, recipes: readonly LoadedPlugin<"runtime-observer">[], outputDir: string) {
  const timeoutMs = loaded.config.runtimeObserverTimeoutMs;
  const observable = createRuntimeObservable(timeoutMs);
  const active: { componentId: string; observer: RuntimeObserver }[] = [];
  const stores: JourneyArtifactStore[] = [];
  const failures: RuntimeObservationFailure[] = [];
  const failure = (observer: string, error: unknown) => failures.push({ topic: "runtime-observer-lifecycle", source: "suite", observer,
    message: error instanceof Error ? error.message : String(error) });
  const closeBounded = async (componentId: string, observer: RuntimeObserver) => {
    try {
      await withDeadline(() => observer.close(), { label: `${componentId} close`, timeoutMs });
    } catch (error) { failure(componentId, error); }
  };
  return {
    observable,
    get files() { return stores.flatMap((store) => store.files); },
    async start() {
      for (const [index, recipe] of recipes.entries()) {
        const componentId = `runtimeObservers[${index}]`;
        const artifacts = fileEvidenceStore(outputDir, `diagnostics/observer-${String(index + 1).padStart(2, "0")}`);
        stores.push(artifacts);
        let observer: RuntimeObserver | undefined;
        try {
          observer = await withDeadline(
            () => recipe.create(undefined, pluginContext({ configPath: loaded.path, env: loaded.env, testId: "suite", componentId, artifacts })),
            { label: `${componentId} create`, timeoutMs }
          );
          await withDeadline(() => observer!.start(observable.source), { label: `${componentId} start`, timeoutMs });
          active.push({ componentId, observer });
        } catch (error) {
          failure(componentId, error);
          if (observer) await closeBounded(componentId, observer);
        }
      }
    },
    async close() {
      try {
        for (const { componentId, observer } of [...active].reverse()) {
          await closeBounded(componentId, observer);
        }
        const all = [...failures, ...observable.failures];
        if (all.length) {
          const artifacts = fileEvidenceStore(outputDir, "diagnostics");
          stores.push(artifacts);
          await artifacts.write({ name: "errors.json", data: JSON.stringify(all, null, 2), contentType: "application/json" });
        }
      } finally { observable.close(); }
    }
  };
}
