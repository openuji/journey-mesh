import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JourneyPluginContext } from "@openuji/journey-plugin";
import { journeyMeshPlugin as managed } from "../src/emulator/plugin.js";
import { journeyMeshPlugin as external } from "../src/external.js";

test("managed and supplied devices satisfy the same input contract", () => {
  assert.equal(managed.outputs!.devices.id, external.outputs!.devices.id);
});

test("an explicitly supplied device admits only inspection, and incompatible pins fail", async (t) => {
  const sdk = await mkdtemp(join(tmpdir(), "external-android-"));
  t.after(() => rm(sdk, { recursive: true, force: true }));
  await mkdir(join(sdk, "platform-tools"));
  await writeFile(join(sdk, "platform-tools/adb"), `#!/bin/sh
case "$*" in
  "-s supplied shell getprop sys.boot_completed") echo 1 ;;
  "-s supplied shell getprop ro.build.version.sdk") echo 35 ;;
  "-s supplied shell getprop persist.sys.locale") echo en-US ;;
  "-s supplied shell pm path com.android.chrome") echo package:/chrome.apk ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
  const context = { env: { ANDROID_HOME: sdk, ANDROID_UDID: "supplied" } } as unknown as JourneyPluginContext;
  async function bind(options: Record<string, unknown>) {
    const settings = await external.parse(options, context);
    const service = await external.create(settings, context, { inputs: {} });
    assert.ok("resolve" in service);
    return service.resolve({});
  }
  const binding = await bind({ api: 35, locale: "en-US", requiredPackages: ["com.android.chrome"] });
  assert.deepEqual(binding.outputs.devices, { default: { udid: "supplied", api: 35 } });
  assert.equal("release" in binding, false);
  await assert.rejects(bind({ api: 34 }), /must be on API 34/);
});
