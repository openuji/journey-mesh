/**
 * Report interpreter for the Android accessibility observer: turns the recorded hierarchy journal into
 * an evidence report and journey-map node metrics. Reads the run record only; no device runtime.
 */
import { androidPlatform, type AndroidOperationAssessment } from "@openuji/journey-observer-android-accessibility/evidence";
import { nativeAccessibilityInterpreter, type NativeAccessibilityReport } from "@openuji/journey-report-native-accessibility";

export type AndroidAccessibilityReport = NativeAccessibilityReport<"android", AndroidOperationAssessment>;

const limits = Object.freeze([
  "Hierarchy heuristics only; TalkBack behavior and WCAG conformance are not established.",
  "Labels use captured text and descriptions in non-actionable descendant groups.",
  "Bounds may be clipped by the viewport or ancestor containers and may omit expanded hit areas; small reported sizes require manual review. Missing attributes or density remain unassessed."
]);

export const journeyMeshInterpreter = nativeAccessibilityInterpreter(androidPlatform, limits);
