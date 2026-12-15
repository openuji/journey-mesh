import { appiumExecutorName } from "./name.js";
import { type AndroidJourneyClient } from "@journey-mesh/platform-android";
import type { MaterialisingExecutor } from "@journey-mesh/plugin";
import type { InputModalityDecision, JourneyExecutor, JourneyPlanOperation, TransitionPlanOperation } from "@journey-mesh/runner";
import type { AppiumPlatform, NativeAppiumExecutorOptions, NativeTouch } from "./appium-platform.js";
import type { AppiumApplicationConfig, AppiumSession } from "./contracts.js";
import { nativeAppiumExecutor, nativeMaterialisingExecutor, validateNativeDecision, validateNativeOperation, validateNativeTouchMaterialization } from "./execution.js";
import { androidVocabulary, appiumLocatorQuery, appiumObservationQuery, touchInputModalityId, touchTapInputModalityId } from "./queries.js";
import { guardedAndroidSession } from "./guarded-session.js";
import type { ConfiguredNativePolicy } from "./materialisation/policy.js";
import { createWebdriverIoSession } from "./session.js";

export type * from "./contracts.js";
export { appiumAndroidObservationContract } from "./observation-contract.js";
export { appiumServerContract, type AppiumServer } from "./server.js";
export {
  androidVocabulary,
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
export {
  defaultAppiumPolicies, touchNavigationPolicy, type TouchGestureOverride, type TouchNavigationOptions
} from "./materialisation/policies/touch-navigation.js";
export { AppiumMaterialisationProvider, type NativeScreens } from "./materialisation/provider.js";
export type { ConfiguredNativePolicy, NativeInteractionPolicy, NativePolicyInput, NativePolicyOutcome } from "./materialisation/policy.js";
export {
  describeNativeNode, matchNativeLocator, matchNativeObservation, matchNativeTarget, parseNativeScreen, synthesizeNativeLocator,
  type NativePlatformId, type NativeTargetSpec, type RecognizedNativeNode, type RecognizedNativeScreen
} from "./materialisation/recognition.js";

export type AppiumExecutorOptions = NativeAppiumExecutorOptions<AppiumSession, AppiumApplicationConfig, AndroidJourneyClient> & Readonly<{
  preserveApkSignature?: boolean;
}>;

export const validateAppiumOperation = (operation: JourneyPlanOperation, options?: Readonly<{ open?: boolean }>): void =>
  validateNativeOperation(androidAppium, operation, options);
export const validateAppiumDecision = (operation: TransitionPlanOperation, decision: InputModalityDecision): void =>
  validateNativeDecision(androidAppium, operation, decision);

const androidTouch: NativeTouch<AppiumSession> = Object.freeze({
  modalities: Object.freeze([touchTapInputModalityId, touchInputModalityId]),
  moveKinds: Object.freeze([]),
  validate: (materialization) => validateNativeTouchMaterialization("Appium", appiumLocatorQuery, [], materialization),
  locatorQuery: appiumLocatorQuery,
  stepQuery: (_step, locator) => appiumLocatorQuery(locator),
  gesture: () => "tap",
  perform: (session, _step, elementId) => session.tap(elementId)
});

const androidAppium: AppiumPlatform<AppiumSession, AppiumExecutorOptions> = Object.freeze({
  id: "android",
  name: appiumExecutorName,
  label: "Appium",
  locatorLabel: "Native",
  vocabulary: androidVocabulary,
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
  guard: guardedAndroidSession,
  touch: androidTouch
});

export function appiumExecutor(options: AppiumExecutorOptions): JourneyExecutor {
  return nativeAppiumExecutor(androidAppium, options);
}

export function appiumMaterialisingExecutor(options: AppiumExecutorOptions, policy: ConfiguredNativePolicy): MaterialisingExecutor {
  return nativeMaterialisingExecutor(androidAppium, options, policy);
}
