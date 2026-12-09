import type { ResolvedTransitionMaterialization } from "@openuji/journey-execution-model";
import { type IosJourneyClient } from "@openuji/journey-platform-ios";
import type { InputModalityDecision, JourneyExecutor, JourneyPlanOperation, TransitionPlanOperation } from "@openuji/journey-runner";
import type { AppiumPlatform, NativeAppiumExecutorOptions, NativeTouch } from "./appium-platform.js";
import { nativeAppiumExecutor, validateNativeDecision, validateNativeOperation } from "./execution.js";
import type { IosAppiumApplicationConfig, IosAppiumSession } from "./ios-contracts.js";
import { appiumIosExecutorName } from "./name.js";
import { appiumIosObservationContract } from "./observation-contract.js";
import {
  swipeDownMoveKindId,
  touchInputModalityId,
  touchTapInputModalityId,
  xpathLiteral
} from "./queries.js";
import { appiumIosLocatorQuery, appiumIosObservationQuery } from "./ios-queries.js";
import { guardedIosSession } from "./guarded-session.js";
import { createIosWebdriverIoSession } from "./ios-session.js";

export type * from "./ios-contracts.js";
export {
  appiumIosObservationContract,
  appiumIosExecutorName,
  appiumIosLocatorQuery,
  appiumIosObservationQuery,
  swipeDownMoveKindId,
  touchInputModalityId,
  touchTapInputModalityId,
  xpathLiteral
};

export type AppiumIosExecutorOptions = NativeAppiumExecutorOptions<IosAppiumSession, IosAppiumApplicationConfig, IosJourneyClient>;

export const validateAppiumIosOperation = (operation: JourneyPlanOperation): void => validateNativeOperation(iosAppium, operation);
export const validateAppiumIosDecision = (operation: TransitionPlanOperation, decision: InputModalityDecision): void =>
  validateNativeDecision(iosAppium, operation, decision);

function validateIosTouchMaterialization(materialization: ResolvedTransitionMaterialization): void {
  if (materialization.startLocator) {
    throw new Error(`Materialization ${materialization.id}: Appium iOS does not support materializationStartLocatorRef (${materialization.startLocator.id})`);
  }
  if (materialization.steps.length === 0) {
    throw new Error(`Materialization ${materialization.id}: at least one step is required`);
  }
  for (const step of materialization.steps) {
    const where = `Materialization ${materialization.id} step ${step.id}`;
    if (step.locator) appiumIosLocatorQuery(step.locator);
    if (step.kind === "move") {
      if (!step.moveKind) throw new Error(`${where}: a MoveStep without stepMoveKindRef cannot be performed`);
      if (step.moveKind.id !== swipeDownMoveKindId) {
        throw new Error(`${where}: Appium iOS does not support ${step.moveKind.id} through ${touchInputModalityId}`);
      }
    } else if (step.kind === "shortcut") {
      throw new Error(`${where}: Appium iOS does not perform ShortcutSteps through ${touchInputModalityId}`);
    }
  }
}

/** Swipe-down move steps and tap activation steps, each on its own target or the activation target. */
const iosTouch: NativeTouch<IosAppiumSession> = Object.freeze({
  validate: validateIosTouchMaterialization,
  // A move step's own target may still be scrolled out of view.
  stepQuery: (step, locator) => appiumIosLocatorQuery(locator, { requireVisible: step.kind !== "move" }),
  gesture: (step) => step.kind === "move" ? "swipe-down" : "tap",
  perform: (session, step, elementId) => step.kind === "move" ? session.swipeDown(elementId) : session.tap(elementId)
});

const iosAppium: AppiumPlatform<IosAppiumSession, AppiumIosExecutorOptions> = Object.freeze({
  name: appiumIosExecutorName,
  label: "Appium iOS",
  locatorLabel: "Native iOS",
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
