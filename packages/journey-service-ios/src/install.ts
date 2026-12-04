import { defineServicePlugin, noOptions, serviceBinding } from "@openuji/journey-plugin";
import { runOwnedProcess } from "@openuji/journey-plugin/node";
import { iosAppContract, iosDevicesContract } from "@openuji/journey-platform-ios";
import { verifyInstalledIosApp, verifyAppBundleChecksum } from "@openuji/journey-toolkit-ios/installation";

export const journeyMeshPlugin = defineServicePlugin({
  kind: "service", inputs: { application: iosAppContract, devices: iosDevicesContract },
  parse: noOptions,
  create(_settings, context, { inputs: { application, devices } }) {
    return { name: "ios-installation", async resolve({ signal }) {
      await verifyAppBundleChecksum(application);
      const env = { ...process.env, ...context.env };
      for (const { udid } of Object.values(devices)) {
        await runOwnedProcess("xcrun", ["simctl", "install", udid, application.path], { signal, env, timeoutMs: 300_000 });
        const comparison = await verifyInstalledIosApp(application, udid, { signal, env });
        await context.artifacts.write({ name: `ios-installation/${encodeURIComponent(udid)}.json`,
          contentType: "application/json", format: "journey-mesh/ios-installation", data: JSON.stringify(comparison) + "\n" });
        if (!comparison.matches) throw new Error(`Installed application differs on ${udid}`);
      }
      return serviceBinding({});
    } };
  }
});
