import type { ResolvedAccessibleLocator, ResolvedObservationBinding } from "@journey-mesh/runner";
import { nativeQueryCompiler, type NativeQueryVocabulary } from "./query-compiler.js";

/** The iOS accessibility tree, as XCUITest exposes it; roles are model role identifiers explicitly supported by this executor. */
export const iosVocabulary: NativeQueryVocabulary = Object.freeze({
  label: "Appium iOS",
  nativeLabel: "iOS",
  roleAttribute: "type",
  roles: Object.freeze({
    button: ["XCUIElementTypeButton"],
    text: ["XCUIElementTypeStaticText"],
    textbox: ["XCUIElementTypeTextField", "XCUIElementTypeSecureTextField", "XCUIElementTypeSearchField"],
    checkbox: ["XCUIElementTypeSwitch", "XCUIElementTypeCheckBox"],
    list: ["XCUIElementTypeCollectionView", "XCUIElementTypeTable"],
    row: ["XCUIElementTypeCell"],
    image: ["XCUIElementTypeImage"],
    navigation: ["XCUIElementTypeNavigationBar", "XCUIElementTypeTabBar"],
    dialog: ["XCUIElementTypeAlert", "XCUIElementTypeSheet"],
    XCUIElementTypeButton: ["XCUIElementTypeButton"],
    XCUIElementTypeStaticText: ["XCUIElementTypeStaticText"],
    XCUIElementTypeTextField: ["XCUIElementTypeTextField"],
    XCUIElementTypeSecureTextField: ["XCUIElementTypeSecureTextField"],
    XCUIElementTypeCell: ["XCUIElementTypeCell"],
    XCUIElementTypeOther: ["XCUIElementTypeOther"]
  }),
  nameAttributes: ["label", "name", "value", "placeholderValue"],
  features: ["name", "label", "value", "placeholderValue", "type", "enabled", "visible", "accessible", "selected", "focused", "hittable"],
  booleanFeatures: ["enabled", "visible", "accessible", "selected", "focused", "hittable"],
  visibleAttribute: "visible"
});
const ios = nativeQueryCompiler(iosVocabulary);

/** Pure XCUITest XPath compilation: conjunction within bindings, union across bindings. */
export function appiumIosLocatorQuery(locator: ResolvedAccessibleLocator, options: { requireVisible?: boolean } = {}): string {
  return ios.locatorQuery(locator, options);
}

export function appiumIosObservationQuery(bindings: readonly ResolvedObservationBinding[]): string {
  return ios.observationQuery(bindings);
}
