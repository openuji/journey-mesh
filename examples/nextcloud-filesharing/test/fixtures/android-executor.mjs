import { appiumExecutor } from "@openuji/journey-executor-appium";
import { appiumAndroidObservationContract } from "@openuji/journey-executor-appium/observation";

// Two one-pixel PNGs give successive captures different device output.
const screenshots = ["iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC"];

export const journeyMeshPlugin = {
  kind: "executor",
  observationContract: appiumAndroidObservationContract,
  parse: (options) => options,
  create({ udid }, context, { observers }) {
    let capture = 0;
    return appiumExecutor({
      application: { apk: "fixture.apk", package: "fixture", activity: ".Main" },
      devices: Object.fromEntries(context.operations.map((op) => [op.touchpointId, { udid }])),
      client: { resolveEntry: () => ({ kind: "application" }), resolveTransitionValue: () => "fixture" },
      executionObservers: observers,
      sessionFactory: async () => ({
        id: udid, activateApplication() {}, tap() {}, setValue() {}, close() {},
        async findElements() { return [{ elementId: "target" }]; },
        async source() { return `<hierarchy><node text="${udid}-${++capture}" /></hierarchy>`; },
        async screenshot() { return screenshots[capture % screenshots.length]; },
        async deviceMetrics() { return { densityDpi: 420 }; }
      })
    });
  }
};
