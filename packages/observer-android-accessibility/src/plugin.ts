import { appiumAndroidObservationContract } from "@journey-mesh/executor-appium/observation";
import { nativeAccessibilityPlugin } from "@journey-mesh/observer-native-accessibility";
import { androidAccessibilityObserver } from "./index.js";

export const journeyMeshPlugin = nativeAccessibilityPlugin(appiumAndroidObservationContract, androidAccessibilityObserver);
