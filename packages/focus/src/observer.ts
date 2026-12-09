// Run-side Playwright executor-observer entry point (`@journey-mesh/focus/observer`).
// Knows Playwright observation contracts and nothing about UJG.
import { playwrightObservationContract } from "@journey-mesh/executor-playwright/observation";
import { defineExecutorObserverPlugin, knownOptions, optionalString } from "@journey-mesh/plugin";
import { focusObserverKind, focusRestoreObserver, type FocusObserverOptions } from "./focus-observer.js";
import { focusRestoreCheckKind } from "./kind.js";

export { focusObserverKind, focusRestoreCheckKind, focusRestoreObserver };
export type { FocusObserverOptions };

export const journeyMeshPlugin = defineExecutorObserverPlugin({
  kind: "executor-observer",
  observationContract: playwrightObservationContract,
  parse(options) {
    knownOptions(options, ["id"]);
    return { id: optionalString(options.id, "id") ?? focusObserverKind };
  },
  verifiedChecks: () => [focusRestoreCheckKind],
  create(settings) {
    const observer = focusRestoreObserver(settings);
    return { observer, output: ({ result }) => observer.output(result) };
  }
});
