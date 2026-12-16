import { defineServicePlugin, knownOptions, requiredString, serviceBinding } from "@journey-mesh/plugin";
import { androidApkContract } from "@journey-mesh/platform-android";
import { findSdk, ensureApk } from "@journey-mesh/toolkit-android";
import { apkMetadata } from "@journey-mesh/toolkit-android/installation";

export const journeyMeshPlugin = defineServicePlugin({
  kind: "service", outputs: { apk: androidApkContract },
  parse(options, context) {
    knownOptions(options, ["path", "url", "sha256"]);
    const sha256 = requiredString(options.sha256, "sha256");
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error("Expected an APK SHA-256");
    const url = new URL(requiredString(options.url, "url")).href;
    return { url, sha256, path: context.resolvePath(requiredString(options.path, "path")) };
  },
  structureInputs: () => ({}),
  create(settings, context) {
    return { name: "pinned-apk", async resolve({ signal }) {
      await ensureApk({ ...settings, signal });
      const metadata = await apkMetadata(settings.path, await findSdk(context.env), signal);
      return serviceBinding({ apk: { ...metadata, path: settings.path, sha256: settings.sha256 } }, { ...metadata, sha256: settings.sha256 });
    } };
  }
});
