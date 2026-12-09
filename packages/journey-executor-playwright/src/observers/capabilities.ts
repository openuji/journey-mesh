import type { Locator, Page } from "playwright";
import type { InvocationGuard } from "@openuji/journey-runner";
import type { PlaywrightTargetFocusStatus } from "../focus.js";

export type { PlaywrightTargetFocusStatus } from "../focus.js";

export type PlaywrightObservationLocator = Readonly<{
  locator(selector: string): PlaywrightObservationLocator;
  getByRole(...args: Parameters<Locator["getByRole"]>): PlaywrightObservationLocator;
  first(): PlaywrightObservationLocator;
  last(): PlaywrightObservationLocator;
  nth(index: number): PlaywrightObservationLocator;
  and(other: PlaywrightObservationLocator): PlaywrightObservationLocator;
  or(other: PlaywrightObservationLocator): PlaywrightObservationLocator;
  all(): Promise<readonly PlaywrightObservationLocator[]>;
  count: Locator["count"];
  isVisible: Locator["isVisible"];
  boundingBox: Locator["boundingBox"];
  textContent: Locator["textContent"];
  getAttribute: Locator["getAttribute"];
  /** Inspection only; callbacks must not interact with or mutate the application. */
  evaluate: Locator["evaluate"];
}>;

export type PlaywrightObservationPage = Readonly<{
  locator(selector: string): PlaywrightObservationLocator;
  getByRole(...args: Parameters<Page["getByRole"]>): PlaywrightObservationLocator;
  /** Inspection only; callbacks must not interact with or mutate the application. */
  evaluate: Page["evaluate"];
  screenshot(options?: Omit<NonNullable<Parameters<Page["screenshot"]>[0]>, "path">): ReturnType<Page["screenshot"]>;
  viewportSize: Page["viewportSize"];
  url: Page["url"];
}>;

type ScopedHandle<T> = Readonly<{ raw: T; guard: InvocationGuard }>;
const pages = new WeakMap<object, ScopedHandle<Page>>();
const locators = new WeakMap<object, ScopedHandle<Locator>>();

export function observationCapabilities(page: Page, locator: Locator | undefined, guard: InvocationGuard) {
  const read = <T>(name: string, work: () => Promise<T>): Promise<T> => {
    guard.assertActive(name);
    return guard.track(work());
  };
  const query = <T>(name: string, work: () => T): T => { guard.assertActive(name); return work(); };
  const unwrap = (other: PlaywrightObservationLocator) => {
    const handle = locators.get(other);
    if (!handle || handle.guard !== guard) throw new Error("Locator belongs to another observation invocation");
    return handle.raw;
  };
  function wrap(raw: Locator): PlaywrightObservationLocator {
    const facade: PlaywrightObservationLocator = Object.freeze({
      locator: (selector) => query("locator", () => wrap(raw.locator(selector))),
      getByRole: (...args) => query("getByRole", () => wrap(raw.getByRole(...args))),
      first: () => query("first", () => wrap(raw.first())),
      last: () => query("last", () => wrap(raw.last())),
      nth: (index) => query("nth", () => wrap(raw.nth(index))),
      and: (other) => query("and", () => wrap(raw.and(unwrap(other)))),
      or: (other) => query("or", () => wrap(raw.or(unwrap(other)))),
      all: () => read("all", async () => Object.freeze((await raw.all()).map(wrap))),
      count: () => read("count", () => raw.count()),
      isVisible: (...args) => read("isVisible", () => raw.isVisible(...args)),
      boundingBox: (...args) => read("boundingBox", () => raw.boundingBox(...args)),
      textContent: (...args) => read("textContent", () => raw.textContent(...args)),
      getAttribute: (...args) => read("getAttribute", () => raw.getAttribute(...args)),
      evaluate: ((...args: Parameters<Locator["evaluate"]>) => read("evaluate", () => raw.evaluate(...args))) as Locator["evaluate"]
    });
    locators.set(facade, { raw, guard });
    return facade;
  }
  const scopedPage: PlaywrightObservationPage = Object.freeze({
    locator: (selector) => query("locator", () => wrap(page.locator(selector))),
    getByRole: (...args) => query("getByRole", () => wrap(page.getByRole(...args))),
    evaluate: ((...args: Parameters<Page["evaluate"]>) => read("evaluate", () => page.evaluate(...args))) as Page["evaluate"],
    screenshot(options) {
      return read("screenshot", () => {
        if (options && "path" in options) throw new Error("Observation screenshots must be written through the evidence store");
        return page.screenshot(options);
      });
    },
    viewportSize: () => query("viewportSize", () => {
      const viewport = page.viewportSize();
      return viewport ? Object.freeze({ ...viewport }) : null;
    }),
    url: () => query("url", () => page.url())
  });
  pages.set(scopedPage, { raw: page, guard });
  return Object.freeze({ page: scopedPage, ...(locator ? { locator: wrap(locator) } : {}) });
}

/** Scope a read-only target-focus query to one observer invocation so expired observers cannot read retained handles. */
export function scopedTargetFocus(
  check: (operationId: string) => Promise<PlaywrightTargetFocusStatus>,
  guard: InvocationGuard
): (operationId: string) => Promise<PlaywrightTargetFocusStatus> {
  return (operationId) => {
    guard.assertActive("targetFocus");
    return guard.track(check(operationId));
  };
}

/**
 * Explicit trusted integration boundary for tools such as AxeBuilder that need native handles.
 * The callback owns all native work and instrumentation cleanup until its promise settles; it
 * must not retain handles or detach commands. The whole audit occupies the invocation guard,
 * including restoration after revocation. Raw inputs also support standalone, caller-owned audits.
 */
export function withTrustedPlaywrightAudit<T>(
  page: PlaywrightObservationPage | Page,
  locator: PlaywrightObservationLocator | Locator,
  audit: (page: Page, locator: Locator) => Promise<T>
): Promise<T> {
  const scopedPage = pages.get(page);
  const scopedLocator = locators.get(locator);
  if (scopedPage?.guard !== scopedLocator?.guard) throw new Error("Audit handles belong to different observation invocations");
  const run = () => {
    scopedPage?.guard.assertActive("trusted Playwright audit");
    return audit(scopedPage?.raw ?? (page as Page), scopedLocator?.raw ?? (locator as Locator));
  };
  if (!scopedPage) return run();
  scopedPage.guard.assertActive("trusted Playwright audit");
  return scopedPage.guard.track(Promise.resolve().then(run));
}
