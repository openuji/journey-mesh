import type { ScopedFocus } from "@journey-mesh/execution-model";
import type { WebJourneyClient } from "@journey-mesh/platform-web";
import type { Locator, Page } from "playwright";
import { focusedObject } from "./focus.js";
import { pollUntil, toPlaywrightObservationLocator, validatePlaywrightBindings } from "./locators.js";

type Attributes = WebJourneyClient["instanceAttributes"];

export function focusAttributes(focus: ScopedFocus, attributes: Attributes) {
  const feature = focus.binding.surfaceInstanceResolver?.instanceKeyFeature;
  if (!attributes || feature?.value !== "*" || ![attributes.surface, attributes.scope, feature.name].every(name => typeof name === "string" && /^[a-z][a-z0-9-]*$/.test(name)))
    throw new Error("Scoped focus requires scope and surface attributes and an attribute-valued instance key");
  if (!focus.path.length || !focus.path.every(address => address.length === 3 && address.every(part => typeof part === "string" && part.length > 0))
    || focus.path[0][1] !== focus.binding.surfaceId || focus.binding.expectedMatchCount !== 1)
    throw new Error("Scoped focus requires a singular observation of its leaf surface");
  validatePlaywrightBindings([focus.binding]);
  return { ...attributes, key: feature.name };
}

// A page function. The expected address never enters the browser query.
function observedFocus(candidates: Element[], { object, names }: { object: Element | null; names: ReturnType<typeof focusAttributes> }) {
  if (!object || !object.hasAttribute(names.surface) || !candidates.includes(object)) return { detail: "no focused object matching the binding" };
  const paths = candidates.map(element => {
    if (!element.hasAttribute(names.surface)) return undefined;
    const path = [];
    for (let node: Element | null = element; node; node = node.parentElement) {
      if (node.hasAttribute(names.surface)) path.push([
        node.closest(`[${names.scope}]`)?.getAttribute(names.scope), node.getAttribute(names.surface), node.getAttribute(names.key)
      ]);
    }
    return JSON.stringify(path);
  });
  const index = candidates.indexOf(object), path = paths[index]!;
  if (paths.indexOf(path) !== paths.lastIndexOf(path))
    return { detail: `ambiguous scoped focus ${path}` };
  return { path, index };
}

/** Read identity from the focused object and its actual containing surfaces before comparing it to the witness. */
export async function assertScopedFocus(page: Page, expected: ScopedFocus, attributes: Attributes, timeoutMs: number, signal?: AbortSignal): Promise<Locator> {
  const names = focusAttributes(expected, attributes);
  const candidates = await toPlaywrightObservationLocator(page, [expected.binding]);
  const path = JSON.stringify(expected.path);
  let observedIndex = -1;
  await pollUntil(async () => {
    const object = await page.evaluateHandle(focusedObject);
    try {
      const actual = await candidates.evaluateAll(observedFocus, { object, names });
      if (actual.detail !== undefined) return actual.detail;
      if (actual.path !== path) return `observed ${actual.path}`;
      observedIndex = actual.index;
      return "ok";
    } finally { await object.dispose(); }
  }, { message: `Expected scoped focus ${path}`, timeoutMs, signal });
  return candidates.nth(observedIndex);
}
