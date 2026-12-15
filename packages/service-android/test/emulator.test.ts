import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JourneyPluginContext } from "@journey-mesh/plugin";
import { journeyMeshPlugin as managed } from "../src/emulator/plugin.js";
import { journeyMeshPlugin as external } from "../src/external.js";

test("managed and supplied devices satisfy the same input contract and identical structureInputs", async () => {
  assert.equal(managed.outputs!.devices.id, external.outputs!.devices.id);
  const options = {
    api: 35, avd: "local-avd", image: "system-images;android-35;google_apis;x86_64",
    deviceProfile: "pixel_6", locale: "en-US", requiredPackages: ["com.android.chrome"]
  };
  const ctx = { env: { ANDROID_UDID: "emulator-5554" } } as unknown as JourneyPluginContext;
  const managedInputs = managed.structureInputs!(await managed.parse(options, ctx));
  const externalInputs = external.structureInputs!(await external.parse(options, ctx));
  assert.deepEqual(managedInputs, externalInputs, "switching local emulator to CI external device preserves materialisation");
  assert.doesNotMatch(JSON.stringify(externalInputs), /emulator-5554|local-avd/);
  const changed = managed.structureInputs!(await managed.parse({ ...options, locale: "de-DE" }, ctx));
  assert.notDeepEqual(managedInputs, changed);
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
