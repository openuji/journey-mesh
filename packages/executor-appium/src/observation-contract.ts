import { contract } from "@journey-mesh/plugin";
import type { AppiumExecutionObserver } from "./contracts.js";
import type { IosAppiumExecutionObserver } from "./ios-contracts.js";

/**
 * Separate observation contracts for Android (UiAutomator2) and iOS (XCUITest), so an
 * Android accessibility observer cannot be attached to an iOS executor or vice versa.
 * Version 2: transition observations carry the separated `interaction` / `observation` contract.
 */
export const appiumAndroidObservationContract = contract<AppiumExecutionObserver>("@journey-mesh/appium-android-observation/v2");
export const appiumIosObservationContract = contract<IosAppiumExecutionObserver>("@journey-mesh/appium-ios-observation/v2");
