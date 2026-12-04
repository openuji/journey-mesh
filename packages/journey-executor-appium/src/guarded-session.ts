import type { InvocationGuard } from "@openuji/journey-runner";
import type { AppiumSession, NativeAppiumSession } from "./contracts.js";
import type { IosAppiumSession } from "./ios-contracts.js";

function denyMutation(method: string): never {
  throw new Error(`Observers cannot invoke mutating Appium method ${method}`);
}

type ReadCommands<Metrics> = Pick<NativeAppiumSession<Metrics>, "id" | "findElements" | "source" | "screenshot" | "deviceMetrics">;

/** The read commands of a session for one observer invocation, each tracked in `guard.inFlight` while it runs. */
function guardedReads<Metrics>(session: NativeAppiumSession<Metrics>, guard: InvocationGuard): ReadCommands<Metrics> {
  const read = <T>(name: string, work: () => Promise<T>): Promise<T> => {
    guard.assertActive(name);
    return guard.track(work());
  };
  return {
    id: session.id,
    findElements: (xpath: string) => read("findElements", () => session.findElements(xpath)),
    source: () => read("source", () => session.source()),
    screenshot: () => read("screenshot", () => session.screenshot()),
    deviceMetrics: () => read("deviceMetrics", () => session.deviceMetrics())
  };
}

/**
 * Revocable, read-only facade over an Android AppiumSession for one observer invocation.
 * Its type makes every command a decision: a read through `guardedReads`, or denied here.
 */
export function guardedAndroidSession(session: AppiumSession, guard: InvocationGuard): AppiumSession {
  return Object.freeze({
    ...guardedReads(session, guard),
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
 * Its type makes every command a decision: a read through `guardedReads`, or denied here.
 */
export function guardedIosSession(session: IosAppiumSession, guard: InvocationGuard): IosAppiumSession {
  return Object.freeze({
    ...guardedReads(session, guard),
    tap: () => denyMutation("tap"),
    swipeDown: () => denyMutation("swipeDown"),
    setValue: () => denyMutation("setValue"),
    activateApplication: () => denyMutation("activateApplication"),
    terminateApplication: () => denyMutation("terminateApplication"),
    openDeepLink: () => denyMutation("openDeepLink"),
    close: () => denyMutation("close")
  });
}
