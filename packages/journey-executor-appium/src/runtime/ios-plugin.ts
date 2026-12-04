import { iosDevicesContract } from "@openuji/journey-platform-ios";
import { iosAppiumRuntime } from "./appium-ios.js";
import { appiumServicePlugin } from "./server-service.js";

export { appiumIosUp } from "./appium-ios.js";

export const journeyMeshPlugin = appiumServicePlugin(iosAppiumRuntime, iosDevicesContract);
