import type { ElementHandle, Locator, Page } from "playwright";
import type { AccessibleFeature, ResolvedAccessibleLocator, ResolvedObservationBinding, TransitionPlanOperation } from "@journey-mesh/runner";

type LocatorQuery<L> = { locator(selector: string): L; getByRole(...args: Parameters<Page["getByRole"]>): L };
type ComposableLocator<L> = LocatorQuery<L> & { and(other: L): L; or(other: L): L };
export type LocatorRoot = Page | Locator;

/** Without it an accessible name also matches as a part of a longer one. */
export const exactNameFeature = "accessible-name-exact";
const roleOptionFeatureNames = Object.freeze(["expanded", exactNameFeature] as const);

/** The transition's observed object as one locator a step can name, when its observation has a single binding with one locator. */
export function boundLocator(operation: Pick<TransitionPlanOperation, "observation">): ResolvedAccessibleLocator | undefined {
  const bindings = operation.observation?.bindings;
  return bindings?.length === 1 && bindings[0].locators.length === 1 ? bindings[0].locators[0] : undefined;
}

export async function toPlaywrightObservationLocator<L extends ComposableLocator<L>>(
  root: LocatorQuery<L>,
  bindings: readonly ResolvedObservationBinding[]
): Promise<L> {
  if (bindings.length === 0) throw new Error("Expected at least one ObservationBinding");
  const locators = await Promise.all(bindings.map((binding) => toPlaywrightBindingLocator(root, binding)));
  return locators.slice(1).reduce<L>((left, right) => left.or(right), locators[0]!);
}

export async function toPlaywrightLocator<L extends ComposableLocator<L>>(
  root: LocatorQuery<L>,
  locator: ResolvedAccessibleLocator
): Promise<L> {
  const scopedRoot = await locator.contexts.reduce(
    async (currentRoot, contextLocator) => toPlaywrightLocator(await currentRoot, contextLocator),
    Promise.resolve(root)
  );
  if (locator.extensions) return scopedRoot.locator(customCssSelector(locator));
  const roleLocator = getRoleLocator(scopedRoot, locator);
  return locator.features
    .filter((feature) => !(roleOptionFeatureNames as readonly string[]).includes(feature.name))
    .reduce((currentLocator, feature) => applyFeature(currentLocator, feature), roleLocator);
}

function customCssSelector(locator: ResolvedAccessibleLocator): string {
  const extension = locator.extensions;
  const payload = extension?.["urn:openuji:playwright:css"];
  const selector = payload && typeof payload === "object" && !Array.isArray(payload) ? (payload as Record<string, unknown>).selector : undefined;
  if (!extension || Object.keys(extension).length !== 1 || typeof selector !== "string" || !selector.trim()) {
    throw new Error(`Unsupported CustomLocator ${locator.id}; expected urn:openuji:playwright:css with a selector object`);
  }
  return selector;
}

async function toPlaywrightBindingLocator<L extends ComposableLocator<L>>(
  root: LocatorQuery<L>,
  binding: ResolvedObservationBinding
): Promise<L> {
  if (binding.surfaceInstanceResolver && binding.surfaceInstanceResolver.instanceKeyFeature.value !== "*") {
    throw new Error(`Playwright does not support SurfaceInstanceResolver ${binding.surfaceInstanceResolver.id}`);
  }
  if (binding.locators.length === 0) throw new Error(`ObservationBinding ${binding.id} must define at least one locator`);
  const locators = await Promise.all(binding.locators.map((locator) => toPlaywrightLocator(root, locator)));
  return locators.slice(1).reduce<L>((left, right) => left.and(right), locators[0]!);
}

function getRoleLocator<L extends ComposableLocator<L>>(root: LocatorQuery<L>, locator: ResolvedAccessibleLocator): L {
  if (!locator.role) throw new Error(`AccessibleLocator ${locator.id} does not declare a role`);
  if (locator.accessibleDescription) {
    throw new Error(`AccessibleLocator ${locator.id} uses accessibleDescriptionRef, which this executor does not yet support`);
  }
  const exact = booleanFeatureOption(locator, exactNameFeature);
  return root.getByRole(locator.role as never, {
    name: locator.accessibleName ? (exact ? locator.accessibleName : accessibleNamePattern(locator.accessibleName)) : undefined,
    exact,
    expanded: booleanFeatureOption(locator, "expanded")
  });
}

function applyFeature<L>(locator: L, feature: AccessibleFeature): L {
  if (feature.value === "*") return locator;
  throw new Error(`No Playwright executor for AccessibleFeature ${feature.name}`);
}

export async function assertPlaywrightLocator(
  locator: Locator,
  expectedCount: number,
  options: { timeoutMs: number; signal?: AbortSignal }
): Promise<void> {
  await pollUntil(async () => {
    const count = await locator.count();
    return count === expectedCount ? "ok" : `count:${count}`;
  }, { message: `Expected locator count ${expectedCount}`, ...options });
  options.signal?.throwIfAborted();
  if (expectedCount > 0) await locator.first().waitFor({ state: "visible", timeout: options.timeoutMs });
}

export async function pollUntil(
  check: () => Promise<string>,
  options: { message: string; timeoutMs: number; signal?: AbortSignal }
): Promise<void> {
  const startedAt = Date.now();
  let lastValue = "not-run";
  while (Date.now() - startedAt <= options.timeoutMs) {
    options.signal?.throwIfAborted();
    lastValue = await check();
    options.signal?.throwIfAborted();
    if (lastValue === "ok") return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${options.message}; last value: ${lastValue}`);
}

/** Run `work` with the element handles of `locator` and dispose every handle afterwards. */
export async function withElementHandles<T>(locator: Locator, work: (elements: ElementHandle[]) => Promise<T>): Promise<T> {
  const elements = await locator.elementHandles();
  try { return await work(elements); }
  finally { await Promise.all(elements.map((element) => element.dispose())); }
}

function booleanFeatureOption(locator: ResolvedAccessibleLocator, name: string): boolean | undefined {
  const values = locator.features.filter((feature) => feature.name === name && feature.value !== "*");
  if (values.length === 0) return undefined;
  if (values.length > 1) throw new Error(`AccessibleLocator ${locator.id} repeats ${name}`);
  if (values[0]!.value === "true") return true;
  if (values[0]!.value === "false") return false;
  throw new Error(`AccessibleLocator ${locator.id} has invalid ${name} value ${values[0]!.value}`);
}

function accessibleNamePattern(value: string): RegExp {
  return new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
}

const supportedRoles: readonly Parameters<Page["getByRole"]>[0][] = Object.freeze([
  "alert", "alertdialog", "application", "article", "banner", "blockquote", "button", "caption",
  "cell", "checkbox", "code", "columnheader", "combobox", "complementary", "contentinfo", "definition",
  "deletion", "dialog", "directory", "document", "emphasis", "feed", "figure", "form", "generic", "grid",
  "gridcell", "group", "heading", "img", "insertion", "link", "list", "listbox", "listitem", "log", "main",
  "marquee", "math", "meter", "menu", "menubar", "menuitem", "menuitemcheckbox", "menuitemradio", "navigation",
  "none", "note", "option", "paragraph", "presentation", "progressbar", "radio", "radiogroup", "region", "row",
  "rowgroup", "rowheader", "scrollbar", "search", "searchbox", "separator", "slider", "spinbutton", "status",
  "strong", "subscript", "superscript", "switch", "tab", "table", "tablist", "tabpanel", "term", "textbox",
  "time", "timer", "toolbar", "tooltip", "tree", "treegrid", "treeitem"
]);

export function isPlaywrightRole(role: string): boolean {
  return supportedRoles.includes(role as Parameters<Page["getByRole"]>[0]);
}

/** Reject locators this executor cannot resolve, before any browser starts. */
export function validatePlaywrightLocator(locator: ResolvedAccessibleLocator): void {
  if (locator.extensions) { customCssSelector(locator); return; }
  if (!locator.role) throw new Error(`AccessibleLocator ${locator.id} does not declare a role`);
  if (!supportedRoles.includes(locator.role as Parameters<Page["getByRole"]>[0])) throw new Error(`Unsupported Playwright role for AccessibleLocator ${locator.id}`);
  if (locator.accessibleDescription) throw new Error(`AccessibleLocator ${locator.id} uses accessibleDescriptionRef, which this executor does not yet support`);
  booleanFeatureOption(locator, "expanded");
  booleanFeatureOption(locator, exactNameFeature);
  for (const feature of locator.features) {
    if (!roleOptionFeatureNames.includes(feature.name as (typeof roleOptionFeatureNames)[number]) && feature.value !== "*") throw new Error(`No Playwright executor for AccessibleFeature ${feature.name}`);
  }
  locator.contexts.forEach(validatePlaywrightLocator);
}

export function validatePlaywrightBindings(bindings: readonly ResolvedObservationBinding[]): void {
  if (!bindings.length) throw new Error("Expected at least one ObservationBinding");
  for (const binding of bindings) {
    if (binding.surfaceInstanceResolver && binding.surfaceInstanceResolver.instanceKeyFeature.value !== "*") {
      throw new Error(`Playwright does not support SurfaceInstanceResolver ${binding.surfaceInstanceResolver.id}`);
    }
    if (!binding.locators.length) throw new Error(`ObservationBinding ${binding.id} must define at least one locator`);
    binding.locators.forEach(validatePlaywrightLocator);
  }
}
