import { androidDevicesContract } from "@journey-mesh/platform-android";
import { type Contract, defineServicePlugin, knownOptions, requiredString, serviceBinding } from "@journey-mesh/plugin";
import { appiumEndpoint } from "../plugin-options.js";
import { appiumServerContract } from "../server.js";
import { appiumReady } from "./server-lifecycle.js";

export function externalAppiumPlugin(devices: Contract<unknown>) {
  return defineServicePlugin({
    kind: "service", optionalInputs: { devices }, outputs: { server: appiumServerContract },
    parse(options, context) {
      knownOptions(options, ["url", "port"]);
      const url = appiumEndpoint(requiredString(options.url ?? context.env.APPIUM_URL, "external Appium URL"));
      return { url: url.href };
    },
    structureInputs: () => ({}),
    create(server) {
      return { name: "external-appium", async resolve({ signal }) {
        signal?.throwIfAborted();
        if (!await appiumReady(server.url, signal)) throw new Error("The supplied Appium server is unavailable");
        return serviceBinding({ server });
      } };
    }
  });
}

export const journeyMeshPlugin = externalAppiumPlugin(androidDevicesContract);
