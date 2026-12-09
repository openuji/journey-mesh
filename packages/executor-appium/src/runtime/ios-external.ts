import { iosDevicesContract } from "@journey-mesh/platform-ios";
import { externalAppiumPlugin } from "./external.js";

export const journeyMeshPlugin = externalAppiumPlugin(iosDevicesContract);
