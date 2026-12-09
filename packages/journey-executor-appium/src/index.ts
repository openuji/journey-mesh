import { appiumExecutorName } from "./name.js";
import { type AndroidJourneyClient } from "@openuji/journey-platform-android";
import type { InputModalityDecision, JourneyExecutor, JourneyPlanOperation, TransitionPlanOperation } from "@openuji/journey-runner";
import type { AppiumPlatform, NativeAppiumExecutorOptions } from "./appium-platform.js";
import type { AppiumApplicationConfig, AppiumSession } from "./contracts.js";
import { nativeAppiumExecutor } from "./execution.js";
import { appiumCommandForModality, appiumObservationQuery, appiumSupportsModality, touchInputModalityId } from "./queries.js";
import { guardedAndroidSession } from "./guarded-session.js";
import { createWebdriverIoSession } from "./session.js";

export type * from "./contracts.js";
export { appiumAndroidObservationContract } from "./observation-contract.js";
export { appiumServerContract, type AppiumServer } from "./server.js";
export {
  appiumCommandForModality,
  appiumLocatorQuery,
  appiumObservationQuery,
  swipeDownMoveKindId,
  touchInputModalityId,
  touchTapInputModalityId,
  xpathLiteral
} from "./queries.js";
export type { AppiumInteractionCommand } from "./queries.js";
export { appiumSessionKey } from "./execution.js";
export { appiumExecutorName };

export type AppiumExecutorOptions = NativeAppiumExecutorOptions<AppiumSession, AppiumApplicationConfig, AndroidJourneyClient> & Readonly<{
  preserveApkSignature?: boolean;
}>;

export function validateAppiumOperation(operation: JourneyPlanOperation): void {
  if (operation.kind === "state") {
    if (!Number.isInteger(operation.target.expectedMatchCount) || operation.target.expectedMatchCount < 0) throw new Error(`Invalid native match count ${operation.target.expectedMatchCount}`);
    appiumObservationQuery(operation.target.bindings);
  } else if (operation.kind === "transition") {
    if (operation.interaction.kind !== "input") return;
    if (!operation.observation) {
      throw new Error(`Transition ${operation.transition.id}: Appium requires an observable native target to perform interactive transitions`);
    }
    appiumObservationQuery(operation.observation.bindings);
    const inputModalityProfiles = operation.interaction.requiredInputModalityProfiles;
    if (inputModalityProfiles?.every((inputModalityProfile) => inputModalityProfile.modalities.every((modality) => modality.id === touchInputModalityId))) {
      throw new Error(`Transition ${operation.transition.id}: Appium does not perform ${touchInputModalityId} yet`);
    }
    // Declared step chains are not performed natively on Android yet; refuse them rather than tap past them.
    for (const materialization of operation.interaction.materializations) {
      if (appiumSupportsModality(materialization.modality.id) || materialization.modality.id === touchInputModalityId) {
        throw new Error(`Transition ${operation.transition.id}: Appium does not perform TransitionMaterialization ${materialization.id} (${materialization.modality.id}) yet`);
      }
    }
  }
}

/** Authoritative Android decision validation: direct tap/type against an observable target, no materializations yet. */
export function validateAppiumDecision(operation: TransitionPlanOperation, decision: InputModalityDecision): void {
  if (operation.interaction.kind !== "input") throw new Error(`Transition ${operation.transition.id} requires no user input`);
  if (!operation.observation) {
    throw new Error(`Transition ${operation.transition.id}: Appium requires an observable native target to perform interactive transitions`);
  }
  if (decision.materialization) {
    throw new Error(`Transition ${operation.transition.id}: Appium does not perform TransitionMaterialization ${decision.materialization.id} yet`);
  }
  appiumCommandForModality(decision.modality.id);
}

const androidAppium: AppiumPlatform<AppiumSession, AppiumExecutorOptions> = Object.freeze({
  name: appiumExecutorName,
  label: "Appium",
  locatorLabel: "Native",
  validateOperation: validateAppiumOperation,
  validateDecision: validateAppiumDecision,
  observationQuery: appiumObservationQuery,
  validateApplication(application) {
    if (!application.package || !application.activity) throw new Error("Appium requires package and activity configuration");
    if (!application.apk) throw new Error("Appium requires an APK");
  },
  applicationId: (application) => application.package,
  capabilities: (device, options) => ({
    ...(device.capabilities ?? {}),
    ...(options.preserveApkSignature ? { "appium:noSign": true } : {}),
    "appium:udid": device.udid,
    "appium:app": options.application.apk,
    "appium:appPackage": options.application.package,
    "appium:appActivity": options.application.activity,
    "appium:noReset": false,
    "appium:fullReset": true,
    "appium:autoGrantPermissions": true,
    "appium:language": "en",
    "appium:locale": "US",
    "appium:newCommandTimeout": 180
  }),
  defaultSessionFactory: createWebdriverIoSession,
  guard: guardedAndroidSession
});

export function appiumExecutor(options: AppiumExecutorOptions): JourneyExecutor {
  return nativeAppiumExecutor(androidAppium, options);
}
