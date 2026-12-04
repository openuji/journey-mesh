import { findSdk } from "@openuji/journey-toolkit-android";
import { resolve } from "node:path";
import { appiumServerUp, type AppiumRuntime, type AppiumState, type AppiumUpOptions } from "./server-lifecycle.js";

export { appiumDown, type AppiumDownOptions, type AppiumState, type AppiumUpOptions, type Background, type BackgroundHandle } from "./server-lifecycle.js";

/** The Android (UiAutomator2) Appium server. */
export const androidAppiumRuntime: AppiumRuntime = Object.freeze({
  label: "Appium",
  logTag: "appium",
  name: "appium",
  defaultPort: 4723,
  noDevicesMessage: "Appium needs at least one Android device",
  // The example's package scripts expose the shutdown command.
  notReadyHint: "run pnpm appium:down before retrying",
  driver: "uiautomator2",
  async environment(environment) {
    const sdk = await findSdk(environment);
    return { ...environment, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk };
  },
  async checkDevices(devices, capture, env) {
    const adb = resolve(env.ANDROID_HOME!, "platform-tools/adb");
    for (const udid of devices) {
      const device = await capture(adb, ["-s", udid, "get-state"], { optional: true });
      if (device.stdout.trim() !== "device") throw new Error(`Android device ${udid} is not online; start the Android service first`);
    }
  }
});

/** Starts a local Appium server for Android. No example-specific knowledge: the Android devices must already be online. */
export async function appiumUp(options: AppiumUpOptions = {}): Promise<AppiumState> {
  return appiumServerUp(androidAppiumRuntime, options);
}
