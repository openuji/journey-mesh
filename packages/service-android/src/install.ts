import { join } from "node:path";
import { findSdk } from "@journey-mesh/toolkit-android";
import { defineServicePlugin, noOptions, serviceBinding } from "@journey-mesh/plugin";
import { runOwnedProcess } from "@journey-mesh/plugin/node";
import { androidApkContract, androidDevicesContract } from "@journey-mesh/platform-android";
import { verifyInstalledApk, verifyApkChecksum } from "@journey-mesh/toolkit-android/installation";

export const journeyMeshPlugin = defineServicePlugin({
  kind: "service", inputs: { application: androidApkContract, devices: androidDevicesContract },
  parse: noOptions,
  structureInputs: () => ({}),
  create(_settings, context, { inputs: { application, devices } }) {
    return { name: "android-installation", async resolve({ signal }) {
      await verifyApkChecksum(application);
      const env = { ...process.env, ...context.env };
      const adb = join(await findSdk(env), "platform-tools/adb");
      for (const { udid } of Object.values(devices)) {
        await runOwnedProcess(adb, ["-s", udid, "install", "-r", application.path], { env, signal, timeoutMs: 300_000 });
        const comparison = await verifyInstalledApk(application, udid, { signal, env });
        await context.artifacts.write({ name: `android-installation/${encodeURIComponent(udid)}.json`,
          contentType: "application/json", format: "journey-mesh/android-installation", data: JSON.stringify(comparison) + "\n" });
        if (!comparison.matches) throw new Error(`Installed application differs on ${udid}`);
      }
      return serviceBinding({});
    } };
  }
});
