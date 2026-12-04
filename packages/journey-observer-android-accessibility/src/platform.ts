import type { AndroidDeviceMetrics } from "@openuji/journey-executor-appium/observation";
import type { NativeAccessibilityObserverOutput, NativeOperationAssessment, NativePlatform } from "@openuji/journey-observer-native-accessibility/evidence";
import type { AndroidHierarchy } from "./hierarchy.js";

/**
 * Android's identity for native accessibility capture. The executor name is kept as a literal so evidence
 * consumers need no device runtime; a test checks it equals `appiumExecutorName`.
 */
export const androidPlatform: NativePlatform<"android"> = Object.freeze({
  id: "android", label: "Android", typeName: "Android", executorName: "@openuji/journey-executor-appium"
});

export type AndroidOperationAssessment = NativeOperationAssessment<AndroidHierarchy, AndroidDeviceMetrics>;
export type AndroidAccessibilityObserverOutput = NativeAccessibilityObserverOutput<"android", AndroidHierarchy, AndroidDeviceMetrics>;
