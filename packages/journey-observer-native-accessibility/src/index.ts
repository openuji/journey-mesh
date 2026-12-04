/**
 * Native accessibility capture shared by the Android and iOS observers: the journal, hierarchy, metrics
 * and screenshot captures, assessments and measurements. A platform contributes only its identity and
 * hierarchy rules.
 */
export * from "./evidence-entry.js";
export { nativeAccessibilityObserver } from "./observer.js";
export type {
  NativeAccessibilityObserver, NativeAccessibilityObserverOptions, NativeHierarchyRules, NativeInspectionSession, NativeOperationObservation
} from "./observer.js";
export { nativeAccessibilityPlugin } from "./plugin.js";
