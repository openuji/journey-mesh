import { iosDevicesContract } from "@openuji/journey-platform-ios";
import { externalAppiumPlugin } from "./external.js";

export const journeyMeshPlugin = externalAppiumPlugin(iosDevicesContract);
