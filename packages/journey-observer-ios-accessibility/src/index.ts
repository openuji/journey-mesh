import type { IosDeviceMetrics } from "@openuji/journey-executor-appium/observation";
import {
  nativeAccessibilityObserver, type NativeAccessibilityObserver, type NativeAccessibilityObserverOptions
} from "@openuji/journey-observer-native-accessibility";
import { checkIosHierarchy, parseIosHierarchy, redactIosHierarchy, type IosHierarchy } from "./hierarchy.js";
import { iosPlatform } from "./evidence-entry.js";

export * from "./evidence-entry.js";
export { checkIosHierarchy, parseIosHierarchy, redactIosHierarchy } from "./hierarchy.js";

/** Captures XCUITest hierarchies, metrics and screenshots through the Appium iOS observation contract. */
export function iosAccessibilityObserver(
  options: NativeAccessibilityObserverOptions
): NativeAccessibilityObserver<"ios", IosHierarchy, IosDeviceMetrics> {
  return nativeAccessibilityObserver(iosPlatform, { redact: redactIosHierarchy, parse: parseIosHierarchy, check: checkIosHierarchy }, options);
}
