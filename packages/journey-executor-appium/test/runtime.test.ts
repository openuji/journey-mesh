import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import type { JourneyPluginContext, ServicePlugin } from "@openuji/journey-plugin";
import { fileEvidenceStore } from "@openuji/journey-run-record/node";
import { appiumDown, appiumUp } from "../src/runtime/appium.js";
import { journeyMeshPlugin as iosService } from "../src/runtime/ios-plugin.js";
import { journeyMeshPlugin as androidService } from "../src/runtime/plugin.js";

async function fixture(t: TestContext, { stale = false }: { stale?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "journey-appium-runtime-"));
  const example = join(root, "example");
  const sdk = join(root, "sdk");
  const events: { kind: string; args?: string[]; pid?: number; name?: string }[] = [];
  const live = new Set<number>();
  const put = async (path: string, value = ""): Promise<void> => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, value); };
  await put(join(example, ".runtime/android.env"), "ANDROID_UDID=emulator-5554\n");
  await put(join(sdk, "platform-tools/adb"));
  if (stale) await put(join(example, ".runtime/appium.json"), JSON.stringify({ pid: 111, port: 4723, url: "http://127.0.0.1:4723/" }));
  const capture = async (_command: string, args: readonly string[]) => {
    events.push({ kind: "capture", args: [...args] });
    if (args.includes("get-state")) return { stdout: "device\n", stderr: "" };
    if (args.includes("list")) return { stdout: "{}", stderr: "" };
    if (args.includes("command=")) return { stdout: "node appium/index.js --port 4723\n", stderr: "" };
    return { stdout: "", stderr: "" };
  };
  const foreground = async (_command: string, args: readonly string[]) => { events.push({ kind: "foreground", args: [...args] }); };
  const background = async () => { live.add(222); events.push({ kind: "background" }); return { pid: 222 }; };
  const alive = (pid: number) => live.has(pid);
  const signal = (pid: number, name: string) => { events.push({ kind: "signal", pid, name }); live.delete(pid); };
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, example, sdk, events, live, capture, foreground, background, alive, signal };
}

test("Appium lifecycle installs its driver, publishes readiness, reuses, and stops its process", async (t) => {
  const setup = await fixture(t);
  const options = {
    devices: ["emulator-5554"], root: setup.example, environment: { ANDROID_HOME: setup.sdk }, capture: setup.capture, foreground: setup.foreground,
    background: setup.background, alive: setup.alive, signal: setup.signal, ready: async () => true, isPortAvailable: async () => true, pause: async () => {}, log: () => {}
  };
  const state = await appiumUp(options);
  assert.equal(state.pid, 222);
  assert.ok(setup.events.some((event) => event.kind === "foreground" && event.args?.includes("install")));
  await assert.rejects(readFile(join(setup.example, ".runtime/appium.env")), /ENOENT/);
  await appiumUp(options);
  assert.equal(setup.events.filter((event) => event.kind === "background").length, 1);
  await appiumDown({ root: setup.example, capture: setup.capture, alive: setup.alive, signal: setup.signal, pause: async () => {}, log: () => {} });
  assert.ok(setup.events.some((event) => event.kind === "signal" && event.pid === 222 && event.name === "SIGTERM"));
  await assert.rejects(readFile(join(setup.example, ".runtime/appium.env")), /ENOENT/);
});

test("Appium lifecycle replaces dead state and rejects an occupied port", async (t) => {
  const setup = await fixture(t, { stale: true });
  const base = {
    devices: ["emulator-5554"], root: setup.example, environment: { ANDROID_HOME: setup.sdk }, capture: setup.capture, foreground: setup.foreground,
    background: setup.background, alive: setup.alive, ready: async () => true, pause: async () => {}, log: () => {}
  };
  await assert.rejects(appiumUp({ ...base, isPortAvailable: async () => false }), /already in use/);
  const state = await appiumUp({ ...base, isPortAvailable: async () => true });
  assert.equal(state.pid, 222);
});

test("failed Appium shutdown retains its ownership record for a later retry", async (t) => {
  const setup = await fixture(t);
  await appiumUp({ devices: ["emulator-5554"], root: setup.example, environment: { ANDROID_HOME: setup.sdk },
    capture: setup.capture, foreground: setup.foreground, background: setup.background, alive: setup.alive,
    ready: async () => true, isPortAvailable: async () => true, pause: async () => {}, log: () => {} });
  await assert.rejects(appiumDown({ root: setup.example, capture: setup.capture, alive: () => true, signal: () => {}, pause: async () => {}, log: () => {} }), /did not stop/);
  assert.equal(JSON.parse(await readFile(join(setup.example, ".runtime/appium.json"), "utf8")).pid, 222);
});

test("the Android device check reads only standard output, so adb diagnostics on stderr do not hide an online device", async (t) => {
  const setup = await fixture(t);
  const adb = join(setup.sdk, "platform-tools/adb");
  await writeFile(adb, "#!/bin/sh\necho '* daemon not running; starting now' >&2\necho device\n");
  await chmod(adb, 0o755);
  // The port check follows the device check, so reaching it proves the device was accepted.
  await assert.rejects(appiumUp({ devices: ["emulator-5554"], root: setup.example, environment: { ANDROID_HOME: setup.sdk }, isPortAvailable: async () => false, log: () => {} }), /already in use/);
});

test("Appium refuses a mismatched driver, reports a timed-out startup it cannot stop, and stop forgets dead, foreign and unreadable records", async (t) => {
  const setup = await fixture(t);
  const options = {
    devices: ["emulator-5554"], root: setup.example, environment: { ANDROID_HOME: setup.sdk }, capture: setup.capture, foreground: setup.foreground,
    background: setup.background, alive: () => true, signal: () => {}, ready: async () => false, isPortAvailable: async () => true, pause: async () => {}, log: () => {}
  };
  const installed = JSON.stringify({ uiautomator2: { version: "0.0.0" } });
  await assert.rejects(appiumUp({ ...options, capture: async (command, args) => args.includes("list") ? { stdout: installed, stderr: "" } : setup.capture(command, args) }), /APPIUM_HOME contains .* 0\.0\.0; expected/);
  await assert.rejects(appiumUp(options), (error) => error instanceof AggregateError && error.message === "Appium startup and cleanup failed" && /Appium startup timed out/.test(String(error.errors[0])) && /did not stop/.test(String(error.errors[1])));
  const statePath = join(setup.example, ".runtime/appium.json");
  const record = JSON.stringify({ pid: 111, port: 4723, url: "http://127.0.0.1:4723/" });
  const logs: string[] = [];
  const down = (overrides: object) => appiumDown({ root: setup.example, capture: setup.capture, pause: async () => {}, log: (line) => { logs.push(line); }, ...overrides });
  await writeFile(statePath, record);
  await down({ alive: () => false });
  await writeFile(statePath, record);
  await down({ alive: () => true, capture: async () => ({ stdout: "node other.js\n", stderr: "" }) });
  assert.deepEqual(logs, ["[appium:down] Appium is not running", "[appium:down] Recorded pid 111 no longer belongs to this Appium runtime"]);
  await assert.rejects(readFile(statePath), /ENOENT/);
  await writeFile(statePath, "{");
  await assert.rejects(down({}), SyntaxError);
});

test("Appium services parse their port and take devices from the devices input or the recorded device file", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "journey-appium-service-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const context: JourneyPluginContext = {
    artifacts: fileEvidenceStore(root), observations: { async publish() {} }, configPath: join(root, "mesh.yaml"), testId: "test", componentId: "server",
    operations: [], env: {}, resolveOperation() { throw new Error("No operations"); }, resolvePath: (value) => join(root, value)
  };
  for (const [plugin, file, key, provider] of [[androidService, "android.env", "ANDROID_UDID", "Android service"], [iosService, "ios.env", "IOS_UDID", "iOS simulator service"]] as const) {
    const service = plugin as unknown as ServicePlugin;
    assert.deepEqual(Object.keys(service.outputs ?? {}), ["server"]);
    assert.deepEqual(await service.parse({ port: "4799" }, context), { root, port: 4799 });
    await assert.rejects(async () => service.parse({ port: "x" }, context), /port must be an integer from 1 through 65535/);
    // An aborted start stops inside the Appium lifecycle, after the devices were resolved.
    const start = async (inputs: Record<string, unknown>) => (await service.create(await service.parse({}, context), context, { inputs })).start({ signal: AbortSignal.abort() });
    const missing = new RegExp(`^Error: ${provider} did not provide a device$`);
    await rm(join(root, ".runtime"), { recursive: true, force: true });
    await assert.rejects(start({}), /ENOENT/);
    await mkdir(join(root, ".runtime"));
    await writeFile(join(root, ".runtime", file), "OTHER=1\n");
    await assert.rejects(start({}), missing);
    await assert.rejects(start({ devices: { touchpoint: { udid: "" } } }), missing);
    await assert.rejects(start({ devices: { touchpoint: { udid: "device-1" } } }), /aborted/);
    await writeFile(join(root, ".runtime", file), `${key}=device-1\n`);
    await assert.rejects(start({}), /aborted/);
  }
});
