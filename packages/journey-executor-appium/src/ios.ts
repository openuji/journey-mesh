import type { ResolvedTransitionMaterialization } from "@openuji/journey-execution-model";
import { type IosJourneyClient } from "@openuji/journey-platform-ios";
import type { JourneyExecutor, JourneyPlanOperation } from "@openuji/journey-runner";
import type { AppiumPlatform, NativeAppiumExecutorOptions, NativeTouch } from "./appium-platform.js";
import { nativeAppiumExecutor } from "./execution.js";
import type { IosAppiumApplicationConfig, IosAppiumSession } from "./ios-contracts.js";
import { appiumIosExecutorName } from "./name.js";
import { appiumIosObservationContract } from "./observation-contract.js";
import {
  appiumSupportsModality,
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

export function validateAppiumIosOperation(operation: JourneyPlanOperation): void {
  if (operation.kind === "state") {
    if (!Number.isInteger(operation.target.expectedMatchCount) || operation.target.expectedMatchCount < 0) {
      throw new Error(`Invalid native match count ${operation.target.expectedMatchCount}`);
    }
    appiumIosObservationQuery(operation.target.bindings);
  } else if (operation.kind === "transition") {
    if (operation.activation.requiredInputModalityProfiles.length > 0) {
      appiumIosObservationQuery(operation.activation.bindings);
    }
    const materializations = operation.materializations ?? [];
    for (const materialization of materializations) {
      if (materialization.modality.id === touchInputModalityId) {
        validateIosTouchMaterialization(materialization);
      } else if (appiumSupportsModality(materialization.modality.id)) {
        throw new Error(`Transition ${operation.transition.id}: Appium iOS does not perform TransitionMaterialization ${materialization.id} (${materialization.modality.id}) yet`);
      }
    }
    const allowsTouch = operation.activation.requiredInputModalityProfiles.some((inputModalityProfile) =>
      inputModalityProfile.modalities.some((modality) => modality.id === touchInputModalityId)
    );
    if (allowsTouch && !materializations.some((materialization) => materialization.modality.id === touchInputModalityId)) {
      throw new Error(`Transition ${operation.transition.id}: ${touchInputModalityId} requires a TransitionMaterialization`);
    }
  }
}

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
  validateOperation: validateAppiumIosOperation,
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
    "appium:autoAcceptAlerts": true,
    "appium:settings[defaultActiveApplication]": "auto",
    "appium:settings[keyboardWaitTimeout]": 5000
  }),
  defaultSessionFactory: createIosWebdriverIoSession,
  guard: guardedIosSession,
  interruptionQuery: "//XCUIElementTypeAlert//XCUIElementTypeButton[@label='Allow' or @label='Allow While Using App' or @label='Continue' or @label='Not Now'] | //XCUIElementTypeSheet//XCUIElementTypeButton[@label='Not Now'] | //XCUIElementTypeButton[@label='Not Now' and @visible='true']",
  touch: iosTouch
});

export function appiumIosExecutor(options: AppiumIosExecutorOptions): JourneyExecutor {
  return nativeAppiumExecutor(iosAppium, options);
}
