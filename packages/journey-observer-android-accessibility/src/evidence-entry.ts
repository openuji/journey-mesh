/**
 * What the Android accessibility observer records, for consumers of run records.
 * Types and pure helpers only: importing this entry loads no device runtime.
 */
export type * from "./hierarchy.js";
export { androidPlatform } from "./platform.js";
export type { AndroidAccessibilityObserverOutput, AndroidOperationAssessment } from "./platform.js";
