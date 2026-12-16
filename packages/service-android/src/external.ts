import { join } from "node:path";
import { defineServicePlugin, requiredString, optionalString, knownOptions, stringArray, serviceBinding } from "@journey-mesh/plugin";
import { runOwnedProcess } from "@journey-mesh/plugin/node";
import { androidDevicesContract } from "@journey-mesh/platform-android";
import { findSdk } from "@journey-mesh/toolkit-android";

export const journeyMeshPlugin = defineServicePlugin({
  kind: "service", outputs: { devices: androidDevicesContract },
  parse({ udid, ...pins }, context) {
    knownOptions(pins, ["api", "locale", "requiredPackages", "avd", "deviceProfile", "image", "localImages"]);
    const api = pins.api;
    if (api !== undefined && (typeof api !== "number" || !Number.isSafeInteger(api) || api <= 0)) throw new Error("Android API must be a positive integer");
    const target = {
      api, deviceProfile: optionalString(pins.deviceProfile, "deviceProfile"),
      locale: optionalString(pins.locale, "locale"), packages: stringArray(pins.requiredPackages ?? [], "requiredPackages")
    };
    return { target, udid: requiredString(udid ?? context.env.ANDROID_UDID, "external Android UDID") };
  },
  structureInputs: ({ target }) => ({
    default: { api: target.api ?? null, deviceProfile: target.deviceProfile ?? null, locale: target.locale ?? null, requiredPackages: target.packages }
  }),
  create({ target, udid }, context) {
    return { name: "external-android", async resolve({ signal }) {
      const env = { ...process.env, ...context.env };
      const adb = join(await findSdk(env), "platform-tools/adb");
      const shell = (...args: string[]) => runOwnedProcess(adb, ["-s", udid, "shell", ...args], { env, signal, stdoutOnly: true, timeoutMs: 30_000 });
      const boot = await shell("getprop", "sys.boot_completed");
      const api = Number(await shell("getprop", "ro.build.version.sdk"));
      if (boot.trim() !== "1" || !Number.isSafeInteger(api) || api <= 0) throw new Error(`Device ${udid} is not ready`);
      if (target.api !== undefined && api !== target.api) throw new Error(`Device ${udid} must be on API ${target.api}`);
      if (target.locale) {
        const locale = (await shell("getprop", "persist.sys.locale")).trim() || (await shell("getprop", "ro.product.locale")).trim();
        if (locale !== target.locale) throw new Error(`Device ${udid} must use locale ${target.locale}`);
      }
      for (const pkg of target.packages) {
        if (!(await shell("pm", "path", pkg)).includes("package:")) throw new Error(`Device ${udid} is missing ${pkg}`);
      }
      return serviceBinding({ devices: { default: { udid, api } } }, { api }, [`Android ${udid}`]);
    } };
  }
});
