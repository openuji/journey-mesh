import type { JourneyObserverOutput } from "@openuji/journey-core";
import { booleanOption, defineExecutorObserverPlugin, knownOptions, requiredString, stringArray, type Contract } from "@openuji/journey-plugin";
import type { RunResult } from "@openuji/journey-runner";
import type { NativeAccessibilityObserverOptions } from "./observer.js";

/** The executor-observer plugin of a native platform: shared options, the platform's contract and observer. */
export function nativeAccessibilityPlugin<O>(
  observationContract: Contract<O>,
  createObserver: (options: NativeAccessibilityObserverOptions) => O & { output(result: RunResult): JourneyObserverOutput }
) {
  return defineExecutorObserverPlugin({
    kind: "executor-observer", observationContract,
    parse(options) {
      knownOptions(options, ["reportId", "strict", "screenshots", "excludedPhaseIds"]);
      return {
        reportId: requiredString(options.reportId, "reportId"), strict: booleanOption(options.strict), screenshots: booleanOption(options.screenshots, true),
        ...(options.excludedPhaseIds !== undefined ? { excludedPhaseIds: stringArray(options.excludedPhaseIds, "excludedPhaseIds") } : {})
      };
    },
    create(settings, context) {
      const observer = createObserver({ ...settings, writeArtifact: (input) => context.artifacts.write(input) });
      return { observer, output: ({ result }) => observer.output(result) };
    }
  });
}
