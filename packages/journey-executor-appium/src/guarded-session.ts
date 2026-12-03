import type { InvocationGuard } from "@openuji/journey-runner";
import type { AppiumSession } from "./contracts.js";
import type { IosAppiumSession } from "./ios-contracts.js";

function denyMutation(method: string): never {
  throw new Error(`Observers cannot invoke mutating Appium method ${method}`);
}

/**
 * Revocable, read-only facade over an Android AppiumSession for one observer invocation.
 * Tracks every active read command in `guard.inFlight` and rejects mutating commands.
 */
export function guardedAndroidSession(session: AppiumSession, guard: InvocationGuard): AppiumSession {
  const read = <T>(name: string, work: () => Promise<T>): Promise<T> => {
    guard.assertActive(name);
    return guard.track(work());
  };
  return Object.freeze({
    id: session.id,
    findElements: (xpath: string) => read("findElements", () => session.findElements(xpath)),
    source: () => read("source", () => session.source()),
    screenshot: () => read("screenshot", () => session.screenshot()),
    deviceMetrics: () => read("deviceMetrics", () => session.deviceMetrics()),
    tap: () => denyMutation("tap"),
    setValue: () => denyMutation("setValue"),
    activateApplication: () => denyMutation("activateApplication"),
    terminateApplication: () => denyMutation("terminateApplication"),
    clearApplication: () => denyMutation("clearApplication"),
    openDeepLink: () => denyMutation("openDeepLink"),
    close: () => denyMutation("close")
  });
}

/**
 * Revocable, read-only facade over an iOS AppiumSession for one observer invocation.
 * Tracks every active read command in `guard.inFlight` and rejects mutating commands.
 */
export function guardedIosSession(session: IosAppiumSession, guard: InvocationGuard): IosAppiumSession {
  const read = <T>(name: string, work: () => Promise<T>): Promise<T> => {
    guard.assertActive(name);
    return guard.track(work());
  };
  return Object.freeze({
    id: session.id,
    findElements: (xpath: string) => read("findElements", () => session.findElements(xpath)),
    source: () => read("source", () => session.source()),
    screenshot: () => read("screenshot", () => session.screenshot()),
    deviceMetrics: () => read("deviceMetrics", () => session.deviceMetrics()),
    tap: () => denyMutation("tap"),
    swipeDown: () => denyMutation("swipeDown"),
    setValue: () => denyMutation("setValue"),
    activateApplication: () => denyMutation("activateApplication"),
    terminateApplication: () => denyMutation("terminateApplication"),
    openDeepLink: () => denyMutation("openDeepLink"),
    close: () => denyMutation("close")
  });
}
