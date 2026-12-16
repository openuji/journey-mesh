import { type IosJourneyClient } from "@journey-mesh/platform-ios";
import type { MaterialisingExecutor } from "@journey-mesh/plugin";
import type { InputModalityDecision, JourneyExecutor, JourneyPlanOperation, RequiredMovement, TransitionPlanOperation } from "@journey-mesh/runner";
import type { AppiumPlatform, NativeAppiumExecutorOptions, NativeTouch } from "./appium-platform.js";
import { nativeAppiumExecutor, nativeMaterialisingExecutor, validateNativeDecision, validateNativeOperation, validateNativeRequirement, validateNativeTouchMaterialization } from "./execution.js";
import type { IosAppiumApplicationConfig, IosAppiumSession } from "./ios-contracts.js";
import { appiumIosExecutorName } from "./name.js";
import { appiumIosObservationContract } from "./observation-contract.js";
import {
  swipeDownMoveKindId,
  touchInputModalityId,
  touchTapInputModalityId,
  xpathLiteral
} from "./queries.js";
import { appiumIosLocatorQuery, appiumIosObservationQuery, iosVocabulary } from "./ios-queries.js";
import { guardedIosSession } from "./guarded-session.js";
import type { ConfiguredNativePolicy } from "./materialisation/policy.js";
import { createIosWebdriverIoSession } from "./ios-session.js";

export type * from "./ios-contracts.js";
export {
  appiumIosObservationContract,
  appiumIosExecutorName,
  appiumIosLocatorQuery,
  appiumIosObservationQuery,
  iosVocabulary,
  swipeDownMoveKindId,
  touchInputModalityId,
  touchTapInputModalityId,
  xpathLiteral
};
export { touchNavigationPolicy } from "./materialisation/policies/touch-navigation.js";
export { AppiumMaterialisationProvider, type NativeScreens } from "./materialisation/provider.js";
export type * from "./materialisation/policy.js";
export { describeNativeNode, type RecognizedNativeNode, type RecognizedNativeScreen } from "./materialisation/recognition.js";

export type AppiumIosExecutorOptions = NativeAppiumExecutorOptions<IosAppiumSession, IosAppiumApplicationConfig, IosJourneyClient>;

export const validateAppiumIosOperation = (operation: JourneyPlanOperation): void => validateNativeOperation(iosAppium, operation);
export const validateAppiumIosRequirement = (movement: RequiredMovement): void => validateNativeRequirement(iosAppium, movement);
export const validateAppiumIosDecision = (operation: TransitionPlanOperation, decision: InputModalityDecision): void =>
  validateNativeDecision(iosAppium, operation, decision);

const iosMoveKinds = Object.freeze([swipeDownMoveKindId]);

/** Swipe-down move steps and tap activation steps, each on its own target or the activation target. */
const iosTouch: NativeTouch<IosAppiumSession> = Object.freeze({
  modalities: Object.freeze([touchInputModalityId, touchTapInputModalityId]),
  moveKinds: iosMoveKinds,
  validate: (materialization) => validateNativeTouchMaterialization("Appium iOS", appiumIosLocatorQuery, iosMoveKinds, materialization),
  locatorQuery: appiumIosLocatorQuery,
  // A move step's own target may still be scrolled out of view.
  stepQuery: (step, locator) => appiumIosLocatorQuery(locator, { requireVisible: step.kind !== "move" }),
  gesture: (step) => step.kind === "move" ? "swipe-down" : "tap",
  perform: (session, step, elementId) => step.kind === "move" ? session.swipeDown(elementId) : session.tap(elementId)
});

const iosAppium: AppiumPlatform<IosAppiumSession, AppiumIosExecutorOptions> = Object.freeze({
  id: "ios",
  name: appiumIosExecutorName,
  label: "Appium iOS",
  locatorLabel: "Native iOS",
  vocabulary: iosVocabulary,
  observationQuery: appiumIosObservationQuery,
  validateApplication(application) {
    if (!application.bundleId) throw new Error("Appium iOS requires bundleId configuration");
    if (!application.app) throw new Error("Appium iOS requires an app bundle path");
  },
  applicationId: (application) => application.bundleId,
  capabilities: (device, options) => ({
    ...(device.capabilities ?? {}),
    "appium:udid": device.udid,
    "appium:app": options.application.app,
    "appium:bundleId": options.application.bundleId,
    "appium:noReset": false,
    "appium:fullReset": true,
    "appium:language": "en",
    "appium:locale": "en_US",
    "appium:newCommandTimeout": 300,
    // The first launch compiles WebDriverAgent, which takes minutes on a slow Intel host.
    "appium:wdaLaunchTimeout": 600_000,
    "appium:settings[defaultActiveApplication]": "auto",
    "appium:settings[respectSystemAlerts]": true,
    "appium:settings[keyboardWaitTimeout]": 5000
  }),
  defaultSessionFactory: createIosWebdriverIoSession,
  guard: guardedIosSession,
  touch: iosTouch
});

export function appiumIosExecutor(options: AppiumIosExecutorOptions): JourneyExecutor {
  return nativeAppiumExecutor(iosAppium, options);
}

export function appiumIosMaterialisingExecutor(options: AppiumIosExecutorOptions, policy: ConfiguredNativePolicy): MaterialisingExecutor {
  return nativeMaterialisingExecutor(iosAppium, options, policy);
}
