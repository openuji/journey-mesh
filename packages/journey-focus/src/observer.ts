// Run-side Playwright executor-observer entry point (`@openuji/journey-focus/observer`).
// Knows Playwright observation contracts and nothing about UJG.
import { playwrightObservationContract } from "@openuji/journey-executor-playwright/observation";
import { defineExecutorObserverPlugin, knownOptions, optionalString } from "@openuji/journey-plugin";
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
