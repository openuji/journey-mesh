import { appiumServerUp, type AppiumRuntime, type AppiumState, type AppiumUpOptions } from "./server-lifecycle.js";

/** The iOS (XCUITest) Appium server. */
export const iosAppiumRuntime: AppiumRuntime = Object.freeze({
  label: "Appium iOS",
  logTag: "appium:ios",
  name: "appium-ios",
  defaultPort: 4725,
  noDevicesMessage: "Appium iOS needs at least one simulator device",
  notReadyHint: "stop it before retrying",
  driver: "xcuitest",
  environment: async (environment) => ({ ...environment }),
  async checkDevices(devices, capture) {
    // The simulator has just booted and simctl can still be slow to answer, as long as it is during the boot itself.
    const simList = JSON.parse((await capture("xcrun", ["simctl", "list", "devices", "--json"], { timeout: 300_000 })).stdout) as
      { devices?: Record<string, Array<{ udid: string; state: string }>> };
    const booted = new Set(Object.values(simList.devices ?? {}).flat().filter((item) => item.state === "Booted").map((item) => item.udid));
    for (const udid of devices) {
      if (!booted.has(udid)) throw new Error(`iOS simulator ${udid} is not booted; start the iOS simulator service first`);
    }
  }
});

/** Starts a local Appium server with XCUITest; never requires Android SDK tooling. */
export async function appiumIosUp(options: AppiumUpOptions = {}): Promise<AppiumState> {
  return appiumServerUp(iosAppiumRuntime, options);
}
