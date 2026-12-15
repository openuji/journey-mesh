import { androidDevicesContract } from "@journey-mesh/platform-android";
import { join } from "node:path";
import { defineEnvironmentPlugin, requiredString } from "@journey-mesh/plugin";
import { runOwnedProcess } from "@journey-mesh/plugin/node";
import { findSdk } from "@journey-mesh/toolkit-android";
import { journeyMeshPlugin as sharing } from "./plugin.js";

/** Each input mode signs in through a clean Chrome custom tab on the fixture emulator. */
export const journeyMeshPlugin = defineEnvironmentPlugin({
  kind: "environment", inputs: { devices: androidDevicesContract },
  async parse({ browserEmulator, ...options }, context) {
    return { device: requiredString(browserEmulator, "browserEmulator"), sharing: await sharing.parse(options, context) };
  },
  verifiedEffects: (settings) => sharing.verifiedEffects?.(settings.sharing) ?? [],
  structureInputs: (settings) => sharing.structureInputs!(settings.sharing),
  async create(settings, context, { inputs }) {
    const device = inputs.devices[settings.device];
    if (!device) throw new Error(`Missing fixture device ${settings.device}`);
    const environment = await sharing.create(settings.sharing, context, { inputs: {} });
    return {
      ...environment,
      async setup(execution, resources) {
        const adb = join(await findSdk(context.env), "platform-tools", "adb");
        const shell = (...args: string[]) => runOwnedProcess(adb, ["-s", device.udid, "shell", ...args], { env: { ...process.env, ...context.env }, signal: execution.signal, timeoutMs: 30_000 });
        if ((await shell("getprop", "ro.kernel.qemu")).trim() !== "1") {
          throw new Error("The clean Chrome fixture requires an Android emulator");
        }
        if ((await shell("pm", "clear", "com.android.chrome")).trim() !== "Success") {
          throw new Error("Could not clear Chrome on the fixture emulator");
        }
        await shell("pm", "grant", "com.android.chrome", "android.permission.POST_NOTIFICATIONS");
        await environment.setup?.(execution, resources);
      }
    };
  }
});
