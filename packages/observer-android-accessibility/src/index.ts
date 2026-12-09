import type { AndroidDeviceMetrics } from "@journey-mesh/executor-appium/observation";
import {
  nativeAccessibilityObserver, type NativeAccessibilityObserver, type NativeAccessibilityObserverOptions
} from "@journey-mesh/observer-native-accessibility";
import { checkAndroidHierarchy, parseAndroidHierarchy, redactAndroidHierarchy, type AndroidHierarchy } from "./hierarchy.js";
import { androidPlatform } from "./evidence-entry.js";

export * from "./evidence-entry.js";
export { checkAndroidHierarchy, parseAndroidHierarchy, redactAndroidHierarchy } from "./hierarchy.js";

/** Captures UiAutomator2 hierarchies, metrics and screenshots through the Appium Android observation contract. */
export function androidAccessibilityObserver(
  options: NativeAccessibilityObserverOptions
): NativeAccessibilityObserver<"android", AndroidHierarchy, AndroidDeviceMetrics> {
  return nativeAccessibilityObserver(androidPlatform, { redact: redactAndroidHierarchy, parse: parseAndroidHierarchy, check: checkAndroidHierarchy }, options);
}
