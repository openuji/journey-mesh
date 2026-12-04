import { iosDevicesContract } from "@openuji/journey-platform-ios";
import { iosAppiumRuntime } from "./appium-ios.js";
import { appiumServicePlugin } from "./server-service.js";

export { appiumIosUp } from "./appium-ios.js";

/**
 * Manages the local Appium server for iOS (XCUITest); requires target simulators to be booted.
 * With the optional `devices` input it checks those simulators; without it, the simulator UDID
 * recorded in `.runtime/ios.env`. Publishes `APPIUM_IOS_URL` to `.runtime/appium-ios.env`.
 */
export const journeyMeshPlugin = appiumServicePlugin({
  runtime: iosAppiumRuntime,
  devices: iosDevicesContract,
  recordedDevice: { file: "ios.env", key: "IOS_UDID" },
  missingDeviceMessage: "iOS simulator service did not provide a device",
  publication: { file: "appium-ios.env", key: "APPIUM_IOS_URL" }
});
