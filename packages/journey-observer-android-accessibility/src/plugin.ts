import { appiumAndroidObservationContract } from "@openuji/journey-executor-appium/observation";
import { nativeAccessibilityPlugin } from "@openuji/journey-observer-native-accessibility";
import { androidAccessibilityObserver } from "./index.js";

export const journeyMeshPlugin = nativeAccessibilityPlugin(appiumAndroidObservationContract, androidAccessibilityObserver);
