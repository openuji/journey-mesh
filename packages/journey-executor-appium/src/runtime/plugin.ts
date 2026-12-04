import { androidDevicesContract } from "@openuji/journey-platform-android";
import { androidAppiumRuntime } from "./appium.js";
import { appiumServicePlugin } from "./server-service.js";

export {
  appiumDown, appiumUp, type AppiumDownOptions, type AppiumState, type AppiumUpOptions, type Background, type BackgroundHandle
} from "./appium.js";
export * from "./appium-server.js";

/**
 * Manages the local Appium server; requires the Android devices to be up. With the optional
 * `devices` input it checks those devices; without it, the device recorded in `.runtime/android.env`.
 * One server drives every device: UiAutomator2 assigns each session its own system port.
 */
export const journeyMeshPlugin = appiumServicePlugin({
  runtime: androidAppiumRuntime,
  devices: androidDevicesContract,
  recordedDevice: { file: "android.env", key: "ANDROID_UDID" },
  missingDeviceMessage: "Android service did not provide a device",
  publication: { file: "appium.env", key: "APPIUM_URL" }
});
