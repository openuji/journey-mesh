/**
 * What native accessibility observers record, for consumers of run records.
 * Types and pure helpers only: importing this entry loads no device runtime.
 */
export type * from "./evidence.js";
export { nativeAccessibilityKind } from "./platform.js";
export type { NativeAccessibilityKind, NativePlatform } from "./platform.js";
export { assessNativeOperations } from "./classify.js";
export type { NativeOperationAssessment } from "./classify.js";
export { isNativeAccessibilityOutput } from "./output.js";
export { evidenceSnapshot } from "./snapshot.js";
export type { NativeAccessibilityObserverOutput, NativeRecordedEvidence } from "./output.js";
