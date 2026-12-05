import { androidDevicesContract } from "@openuji/journey-platform-android";
import { androidAppiumRuntime } from "./appium.js";
import { appiumServicePlugin } from "./server-service.js";

export {
  appiumDown, appiumUp, type AppiumDownOptions, type AppiumState, type AppiumUpOptions, type Background, type BackgroundHandle
} from "./appium.js";
export * from "./appium-server.js";

export const journeyMeshPlugin = appiumServicePlugin(androidAppiumRuntime, androidDevicesContract);
