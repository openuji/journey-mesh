import {
  keyboardTextEntryInputModalityId,
  swipeDownMoveKindId,
  touchInputModalityId
} from "@openuji/journey-execution-model";
import type {
  ActivationBackedTransitionPlanOperation,
  ResolvedAccessibleLocator,
  ResolvedObservationBinding,
  TransitionPlanOperation
} from "@openuji/journey-runner";
import { nativeQueryCompiler, xpathLiteral } from "./query-compiler.js";

export { swipeDownMoveKindId, touchInputModalityId };
export { xpathLiteral };

/** The Android accessibility tree, as UiAutomator2 exposes it; roles are model vocabulary identifiers explicitly supported by this executor. */
const android = nativeQueryCompiler({
  label: "Appium",
  nativeLabel: "native",
  roleAttribute: "class",
  roles: Object.freeze({
    button: ["android.widget.Button", "android.widget.ImageButton"],
    text: ["android.widget.TextView"],
    textbox: ["android.widget.EditText"],
    checkbox: ["android.widget.CheckBox"],
    list: ["androidx.recyclerview.widget.RecyclerView", "android.widget.ListView"],
    "android.view.ViewGroup": ["android.view.ViewGroup"],
    "android.widget.TextView": ["android.widget.TextView"],
    "android.widget.Button": ["android.widget.Button"]
  }),
  nameAttributes: ["content-desc", "text"],
  features: ["resource-id", "class", "text", "content-desc", "hint", "clickable", "enabled", "selected", "checked"],
  booleanFeatures: ["clickable", "enabled", "selected", "checked"],
  visibleAttribute: "displayed"
});

/** Appium acts on a transition's Command-bound object, so it performs only transitions with a Command activation. */
export function commandActivated(operation: TransitionPlanOperation, label: string): ActivationBackedTransitionPlanOperation {
  if (!operation.activation) throw new Error(`Transition ${operation.transition.id}: ${label} does not perform transitions without a Command activation`);
  return operation;
}

export const touchTapInputModalityId = "urn:openuji:input:touch-tap";
export type AppiumInteractionCommand = "tap" | "type";
export function appiumSupportsModality(id: string): boolean {
  return id === touchTapInputModalityId || id === keyboardTextEntryInputModalityId;
}
export function appiumCommandForModality(id: string): AppiumInteractionCommand {
  if (id === touchTapInputModalityId) return "tap";
  if (id === keyboardTextEntryInputModalityId) return "type";
  throw new Error(`Appium executor does not support input modality ${id}`);
}

/** Pure query compilation: conjunction within bindings, union across bindings. */
export function appiumLocatorQuery(locator: ResolvedAccessibleLocator): string {
  return android.locatorQuery(locator);
}
export function appiumObservationQuery(bindings: readonly ResolvedObservationBinding[]): string {
  return android.observationQuery(bindings);
}
