import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { JourneyPluginContext } from "@journey-mesh/plugin";
import { fileEvidenceStore } from "@journey-mesh/run-record/node";
import { appiumEndpoint, assertLocalAppiumDevices, installationEvidence } from "../src/plugin-options.js";

test("installation evidence is recorded per execution and device, and a differing installation is refused", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "journey-appium-installation-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const context: JourneyPluginContext = {
    artifacts: fileEvidenceStore(directory), observations: { async publish() {} }, configPath: join(directory, "mesh.yaml"), testId: "test", componentId: "executor",
    operations: [], requirements: [], env: {}, resolveOperation() { throw new Error("No operations"); }, resolvePath: (value) => join(directory, value)
  };
  const execution = { runId: "run", executionId: "mode/01", inputMode: { id: "mode" } };
  const verify = (matches: boolean) => installationEvidence({ id: "android", artifactLabel: "APK" }, context, async (udid) => ({ udid, matches }));
  await verify(true)({ udid: "emulator-5554", execution });
  await assert.rejects(verify(false)({ udid: "emulator 5556", execution }), /^Error: Installed APK differs from the built application on emulator 5556$/);
  assert.deepEqual(context.artifacts.files.map(({ name, format, contentType, scope }) => ({ name, format, contentType, scope })), [
    { name: "android-installation/mode%2F01/emulator-5554.json", format: "journey-mesh/android-installation", contentType: "application/json", scope: { runId: "run", executionId: "mode/01", inputModeId: "mode" } },
    { name: "android-installation/mode%2F01/emulator%205556.json", format: "journey-mesh/android-installation", contentType: "application/json", scope: { runId: "run", executionId: "mode/01", inputModeId: "mode" } }
  ]);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(await context.artifacts.read(context.artifacts.files[1]!))), { udid: "emulator 5556", matches: false });
});

test("an Appium endpoint carries no credentials, and a built application needs local Appium with managed devices", () => {
  assert.throws(() => appiumEndpoint("http://user:secret@127.0.0.1:4723/"), /without credentials, query or fragment/);
  assert.throws(() => assertLocalAppiumDevices({ id: "android", artifactLabel: "APK" }, new URL("http://127.0.0.1:4723/"), {}, undefined), /^Error: Built APK verification requires local Appium and the bound devices input$/);
});
