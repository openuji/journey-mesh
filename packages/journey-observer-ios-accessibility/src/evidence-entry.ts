/**
 * What the iOS accessibility observer records, for consumers of run records.
 * Types and pure helpers only: importing this entry loads no device runtime.
 */
export type * from "./hierarchy.js";
export { iosPlatform } from "./platform.js";
export type { IosAccessibilityObserverOutput, IosOperationAssessment } from "./platform.js";
