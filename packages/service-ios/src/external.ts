import { defineServicePlugin, knownOptions, optionalString, requiredString, serviceBinding } from "@journey-mesh/plugin";
import { runOwnedProcess } from "@journey-mesh/plugin/node";
import { iosDevicesContract } from "@journey-mesh/platform-ios";
import { boundIosDevice } from "@journey-mesh/toolkit-ios";

export const journeyMeshPlugin = defineServicePlugin({
  kind: "service", outputs: { devices: iosDevicesContract },
  parse(options, context) {
    knownOptions(options, ["udid", "simulator", "deviceType", "runtime", "locale"]);
    return { udid: requiredString(options.udid ?? context.env.IOS_UDID, "external simulator UDID"),
      deviceType: optionalString(options.deviceType, "deviceType"), runtime: optionalString(options.runtime, "runtime"),
      locale: optionalString(options.locale, "locale") };
  },
  structureInputs: (pins) => ({
    default: { deviceType: pins.deviceType ?? null, runtime: pins.runtime ?? null, locale: pins.locale ?? null }
  }),
  create(pins, context) {
    return { name: "external-ios", async resolve({ signal }) {
      const simctl = (...args: string[]) => runOwnedProcess("xcrun", ["simctl", ...args], { signal, env: { ...process.env, ...context.env }, stdoutOnly: true, timeoutMs: 30_000 });
      const device = boundIosDevice(JSON.parse(await simctl("list", "--json")), pins.udid, pins);
      if (pins.locale) {
        const locale = await simctl("spawn", pins.udid, "defaults", "read", "NSGlobalDomain", "AppleLocale");
        if (locale.trim().replaceAll("_", "-") !== pins.locale.replaceAll("_", "-")) throw new Error(`Simulator ${pins.udid} must use locale ${pins.locale}`);
      }
      return serviceBinding({ devices: { default: device } }, { runtime: device.platformVersion }, [`iOS ${device.udid}`]);
    } };
  }
});
