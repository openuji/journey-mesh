import type { ResolvedAccessibleLocator, ResolvedObservationBinding } from "@openuji/journey-runner";
import { appiumLocatorQuery, appiumObservationQuery } from "../../src/index.js";
import { appiumIosLocatorQuery, appiumIosObservationQuery } from "../../src/ios.js";
import type { Platform } from "./executor.js";

const feature = (name: string, value: string) => ({ id: `feature:${name}`, name, value });
const locator = (id: string, overrides: Partial<ResolvedAccessibleLocator> = {}): ResolvedAccessibleLocator => ({ id, features: [], contexts: [], ...overrides });
const binding = (id: string, locators: readonly ResolvedAccessibleLocator[], overrides: Partial<ResolvedObservationBinding> = {}): ResolvedObservationBinding =>
  ({ id, surfaceId: "surface", eventId: "event", requiredInputModalityProfiles: [], locators, ...overrides });

const list = locator("list", { role: "list" });
const locators: Readonly<Record<string, ResolvedAccessibleLocator>> = {
  named: locator("named", { role: "textbox", accessibleName: "Account" }),
  quoted: locator("quoted", { accessibleName: `It's "quoted"` }),
  scoped: locator("scoped", { role: "button", accessibleName: "Share", contexts: [locator("row", { accessibleName: "Report", contexts: [list] }), list] }),
  booleans: locator("booleans", { role: "checkbox", features: [feature("enabled", "true"), feature("selected", "*")] }),
  nonBoolean: locator("non-boolean", { features: [feature("enabled", "yes")] }),
  unsupportedFeature: locator("unsupported-feature", { features: [feature("bogus", "x")] }),
  unsupportedRole: locator("unsupported-role", { role: "slider" }),
  androidRole: locator("android-role", { role: "android.view.ViewGroup" }),
  iosRole: locator("ios-role", { role: "row" }),
  description: locator("description", { accessibleName: "Account", accessibleDescription: "Explains" }),
  unconstrained: locator("unconstrained", { features: [feature("enabled", "*")] })
};
const bindings: Readonly<Record<string, readonly ResolvedObservationBinding[]>> = {
  union: [binding("first", [locators.named!, locators.booleans!]), binding("second", [locators.quoted!])],
  none: [],
  noLocators: [binding("empty", [])],
  unboundResolver: [binding("resolved", [locators.named!], { surfaceInstanceResolver: { id: "resolver", instanceKeyFeature: feature("text", "*") } })],
  boundResolver: [binding("resolved", [locators.named!], { surfaceInstanceResolver: { id: "resolver", instanceKeyFeature: feature("text", "file.txt") } })]
};

const compile = (work: () => string) => { try { return work(); } catch (error) { return `error: ${(error as Error).message}`; } };

/** Every query the platform compiles for a table of locators and bindings, or the reason it refuses one. */
export function characterizeQueries(platform: Platform) {
  const locatorQuery = platform === "android" ? (value: ResolvedAccessibleLocator) => appiumLocatorQuery(value) : (value: ResolvedAccessibleLocator) => appiumIosLocatorQuery(value);
  const observationQuery = platform === "android" ? appiumObservationQuery : appiumIosObservationQuery;
  return {
    locators: Object.fromEntries(Object.entries(locators).map(([name, value]) => [name, compile(() => locatorQuery(value))])),
    ...(platform === "ios" ? { hiddenAllowed: compile(() => appiumIosLocatorQuery(locators.named!, { requireVisible: false })) } : {}),
    bindings: Object.fromEntries(Object.entries(bindings).map(([name, value]) => [name, compile(() => observationQuery(value))]))
  };
}
