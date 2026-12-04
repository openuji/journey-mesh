/**
 * Report interpreter for the iOS accessibility observer: turns the recorded hierarchy journal into
 * an evidence report and journey-map node metrics. Reads the run record only; no device runtime.
 */
import { iosPlatform, type IosOperationAssessment } from "@openuji/journey-observer-ios-accessibility/evidence";
import { nativeAccessibilityInterpreter, type NativeAccessibilityReport } from "@openuji/journey-report-native-accessibility";

export type IosAccessibilityReport = NativeAccessibilityReport<"ios", IosOperationAssessment>;

const limits = Object.freeze([
  "Hierarchy heuristics only; VoiceOver behavior and WCAG conformance are not established.",
  "Labels use captured accessibility labels, identifiers, and values in non-actionable descendant groups.",
  "Bounds in UIKit points may be clipped by the viewport or ancestor containers and may omit expanded hit areas; targets below 44 × 44 pt require manual review."
]);

export const journeyMeshInterpreter = nativeAccessibilityInterpreter(iosPlatform, limits);
