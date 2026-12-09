import { appiumExecutorName } from "./name.js";
import { type AndroidJourneyClient } from "@openuji/journey-platform-android";
import type { InputModalityDecision, JourneyExecutor, JourneyPlanOperation, TransitionPlanOperation } from "@openuji/journey-runner";
import type { AppiumPlatform, NativeAppiumExecutorOptions } from "./appium-platform.js";
import type { AppiumApplicationConfig, AppiumSession } from "./contracts.js";
import { nativeAppiumExecutor, validateNativeDecision, validateNativeOperation } from "./execution.js";
import { appiumObservationQuery } from "./queries.js";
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

export const validateAppiumOperation = (operation: JourneyPlanOperation): void => validateNativeOperation(androidAppium, operation);
export const validateAppiumDecision = (operation: TransitionPlanOperation, decision: InputModalityDecision): void =>
  validateNativeDecision(androidAppium, operation, decision);

const androidAppium: AppiumPlatform<AppiumSession, AppiumExecutorOptions> = Object.freeze({
  name: appiumExecutorName,
  label: "Appium",
  locatorLabel: "Native",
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
