import { appiumIosObservationContract } from "@journey-mesh/executor-appium/observation";
import { nativeAccessibilityPlugin } from "@journey-mesh/observer-native-accessibility";
import { iosAccessibilityObserver } from "./index.js";

export const journeyMeshPlugin = nativeAccessibilityPlugin(appiumIosObservationContract, iosAccessibilityObserver);
