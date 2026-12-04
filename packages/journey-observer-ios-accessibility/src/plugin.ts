import { appiumIosObservationContract } from "@openuji/journey-executor-appium/observation";
import { nativeAccessibilityPlugin } from "@openuji/journey-observer-native-accessibility";
import { iosAccessibilityObserver } from "./index.js";

export const journeyMeshPlugin = nativeAccessibilityPlugin(appiumIosObservationContract, iosAccessibilityObserver);
