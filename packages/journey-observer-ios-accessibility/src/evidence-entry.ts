/**
 * What the iOS accessibility observer records, for consumers of run records.
 * Types and pure helpers only: importing this entry loads no device runtime.
 */
import type { IosDeviceMetrics } from "@openuji/journey-executor-appium/observation";
import type { NativeOperationAssessment, NativePlatform } from "@openuji/journey-observer-native-accessibility/evidence";
import type { IosHierarchy } from "./hierarchy.js";

export type * from "./hierarchy.js";

/**
 * iOS's identity for native accessibility capture. The executor name is kept as a literal so evidence
 * consumers need no device runtime; a test checks it equals `appiumIosExecutorName`.
 */
export const iosPlatform: NativePlatform<"ios"> = Object.freeze({
  id: "ios", label: "iOS", typeName: "Ios", executorName: "@openuji/journey-executor-appium/ios"
});

export type IosOperationAssessment = NativeOperationAssessment<IosHierarchy, IosDeviceMetrics>;
