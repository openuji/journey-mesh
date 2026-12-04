import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import type { JourneyPluginContext, ServicePlugin } from "@openuji/journey-plugin";
import { fileEvidenceStore } from "@openuji/journey-run-record/node";
import { androidAppiumRuntime, appiumDown, appiumUp } from "../src/runtime/appium.js";
import { startAppiumServer, stopAppiumServer } from "../src/runtime/server-service.js";
import { journeyMeshPlugin as iosService } from "../src/runtime/ios-plugin.js";
import { journeyMeshPlugin as androidService } from "../src/runtime/plugin.js";

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "journey-appium-runtime-"));
  const example = join(root, "example");
  const sdk = join(root, "sdk");
  const events: { kind: string; args?: string[]; pid?: number; name?: string }[] = [];
  const live = new Set<number>();
  const put = async (path: string, value = ""): Promise<void> => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, value); };
  await put(join(example, ".runtime/android.env"), "ANDROID_UDID=emulator-5554\n");
  await put(join(sdk, "platform-tools/adb"));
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
  const path = join(example, ".runtime/services/appium.json");
  const ports = {
    environment: { ANDROID_HOME: sdk }, capture, foreground, background, alive, signal,
    ready: async () => true, isPortAvailable: async () => true, pause: async () => {}, log: () => {}
  };
  const start = (overrides: object = {}, port?: number) =>
    startAppiumServer(androidAppiumRuntime, { file: "appium.env", key: "APPIUM_URL" }, path, { root: example, devices: ["emulator-5554"], ...(port ? { port } : {}) }, { ...ports, ...overrides });
  return { root, example, sdk, events, live, capture, foreground, background, alive, signal, path, start };
}

const recorded = (setup: { path: string }) => readFile(setup.path, "utf8").then((text) => JSON.parse(text) as { state: string; token: string; resource: { server: { pid: number } } });

/** As if the process holding the use lock had exited, as `journey-mesh services up` does once its services run. */
async function holderExits(path: string): Promise<void> {
  const child = spawn(process.execPath, ["-e", ""]);
  await once(child, "exit");
  const lock = JSON.parse(await readFile(`${path}.lock`, "utf8")) as object;
  await writeFile(`${path}.lock`, JSON.stringify({ ...lock, pid: child.pid }));
}

test("an Appium server is started and recorded once, reused while it runs, and stopped only by its owner's release", async (t) => {
  const setup = await fixture(t);
  const owner = await setup.start();
  assert.ok(setup.events.some((event) => event.kind === "foreground" && event.args?.includes("install")));
  assert.equal(await readFile(join(setup.example, ".runtime/appium.env"), "utf8"), "APPIUM_URL=http://127.0.0.1:4723/\n");
  const record = await recorded(setup);
  assert.equal(record.state, "ready");
  assert.equal(record.resource.server.pid, 222);
  await holderExits(setup.path);
  const borrower = await setup.start();
  assert.equal(setup.events.filter((event) => event.kind === "background").length, 1);
  assert.deepEqual(borrower.outputs, owner.outputs);
  assert.deepEqual(borrower.provenance, owner.provenance);
  await borrower.release();
  assert.ok(!setup.events.some((event) => event.kind === "signal"));
  assert.deepEqual(await recorded(setup), record);
  await owner.release();
  assert.ok(setup.events.some((event) => event.kind === "signal" && event.pid === 222 && event.name === "SIGTERM"));
  await assert.rejects(readFile(join(setup.example, ".runtime/appium.env")), /ENOENT/);
  await assert.rejects(readFile(setup.path), /ENOENT/);
});

test("a recorded Appium server is reused only when it was started on the same port for the same devices, and while it answers", async (t) => {
  const setup = await fixture(t);
  await setup.start();
  await holderExits(setup.path);
  const changed = /Appium recorded in .*: its configuration changed since it was started; stop it with journey-mesh services down/;
  await assert.rejects(setup.start({}, 4799), changed);
  await assert.rejects(startAppiumServer(androidAppiumRuntime, { file: "appium.env", key: "APPIUM_URL" }, setup.path, { root: setup.example, devices: ["emulator-5556"] }, { capture: setup.capture, alive: setup.alive }), changed);
  await assert.rejects(setup.start({ ready: async () => false }), /Recorded Appium process 222 is running but not ready; run pnpm appium:down before retrying/);
  assert.equal(setup.events.filter((event) => event.kind === "background").length, 1);
});

test("an Appium server is recorded as soon as its process is spawned, so a failed start whose stop fails too keeps it for services down", async (t) => {
  const setup = await fixture(t);
  await assert.rejects(setup.start({ ready: async () => false, signal: () => {} }), (error: unknown) => error instanceof AggregateError
    && /Appium startup failed, and stopping what it started failed; it stays recorded in .* until journey-mesh services down stops it/.test(error.message));
  const kept = await recorded(setup);
  assert.equal(kept.state, "unconfirmed");
  assert.equal(kept.resource.server.pid, 222);
  await stopAppiumServer(androidAppiumRuntime, setup.path, { root: setup.example, capture: setup.capture, alive: setup.alive, signal: setup.signal, pause: async () => {}, log: () => {} });
  await assert.rejects(readFile(setup.path), /ENOENT/);
  assert.ok(setup.events.some((event) => event.kind === "signal" && event.pid === 222));
});

test("a recorded Appium server that no longer runs is released and replaced, and an occupied port is refused", async (t) => {
  const setup = await fixture(t);
  const envFile = join(setup.example, ".runtime/appium.env");
  await mkdir(dirname(setup.path), { recursive: true });
  await writeFile(envFile, "APPIUM_URL=http://127.0.0.1:4723/\n");
  await writeFile(setup.path, JSON.stringify({ state: "ready", token: "stale", config: { port: 4723, devices: ["emulator-5554"] }, claims: [], resource: {
    server: { pid: 111, port: 4723, url: "http://127.0.0.1:4723/", logPath: "/stale.log", appiumHome: "/appium" },
    publication: { path: envFile, content: "APPIUM_URL=http://127.0.0.1:4723/\n" }
  } }));
  await assert.rejects(setup.start({ isPortAvailable: async () => false }), /already in use/);
  await assert.rejects(readFile(setup.path), /ENOENT/, "the stale record is released, and the failed start drops its claim");
  await assert.rejects(readFile(envFile), /ENOENT/);
  await setup.start();
  const record = await recorded(setup);
  assert.notEqual(record.token, "stale");
  assert.equal(record.resource.server.pid, 222);
});

test("a failed Appium shutdown keeps its ownership record as unconfirmed, so a later shutdown can retry", async (t) => {
  const setup = await fixture(t);
  const owner = await setup.start();
  const stop = (overrides: object) => stopAppiumServer(androidAppiumRuntime, setup.path, { root: setup.example, capture: setup.capture, pause: async () => {}, log: () => {}, ...overrides });
  await assert.rejects(stop({ alive: setup.alive, signal: setup.signal }), /Appium is in use by process \d+/, "the owner still uses it");
  await holderExits(setup.path);
  await assert.rejects(stop({ alive: () => true, signal: () => {} }), /did not stop/);
  assert.equal((await recorded(setup)).state, "unconfirmed");
  assert.equal((await recorded(setup)).resource.server.pid, 222);
  await stop({ alive: setup.alive, signal: setup.signal });
  await assert.rejects(readFile(setup.path), /ENOENT/);
  await assert.rejects(owner.release(), /Appium ownership record .* is gone; this acquisition's release cannot be confirmed/);
});

test("the Android device check reads only standard output, so adb diagnostics on stderr do not hide an online device", async (t) => {
  const setup = await fixture(t);
  const adb = join(setup.sdk, "platform-tools/adb");
  await writeFile(adb, "#!/bin/sh\necho '* daemon not running; starting now' >&2\necho device\n");
  await chmod(adb, 0o755);
  // The port check follows the device check, so reaching it proves the device was accepted.
  await assert.rejects(appiumUp({ devices: ["emulator-5554"], root: setup.example, environment: { ANDROID_HOME: setup.sdk }, isPortAvailable: async () => false, log: () => {} }), /already in use/);
});

test("Appium refuses a mismatched driver, reports a timed-out startup it cannot stop, leaves a process alone that is no longer Appium, and refuses records it cannot read", async (t) => {
  const setup = await fixture(t);
  const options = {
    devices: ["emulator-5554"], root: setup.example, environment: { ANDROID_HOME: setup.sdk }, capture: setup.capture, foreground: setup.foreground,
    background: setup.background, alive: () => true, signal: () => {}, ready: async () => false, isPortAvailable: async () => true, pause: async () => {}, log: () => {}
  };
  const installed = JSON.stringify({ uiautomator2: { version: "0.0.0" } });
  await assert.rejects(appiumUp({ ...options, capture: async (command, args) => args.includes("list") ? { stdout: installed, stderr: "" } : setup.capture(command, args) }), /APPIUM_HOME contains .* 0\.0\.0; expected/);
  await assert.rejects(appiumUp(options), (error) => error instanceof AggregateError && error.message === "Appium startup and cleanup failed" && /Appium startup timed out/.test(String(error.errors[0])) && /did not stop/.test(String(error.errors[1])));
  const state = { pid: 111, port: 4723, url: "http://127.0.0.1:4723/", logPath: "/appium.log", appiumHome: "/appium" };
  const logs: string[] = [];
  const down = (overrides: object) => appiumDown({ root: setup.example, state, capture: setup.capture, pause: async () => {}, log: (line) => { logs.push(line); }, ...overrides });
  await down({ alive: () => false });
  await down({ alive: () => true, capture: async () => ({ stdout: "node other.js\n", stderr: "" }) });
  assert.deepEqual(logs, Array(2).fill("[appium:down] Appium http://127.0.0.1:4723/ (pid 111) no longer runs"));
  await assert.rejects(down({ alive: () => true, capture: async () => { throw new Error("ps failed: operation not permitted"); } }), /ps failed/);
  await assert.rejects(down({ alive: () => true, capture: async () => ({ stdout: "", stderr: "operation not permitted", failed: true }) }),
    /Cannot tell whether Appium http:\/\/127\.0\.0\.1:4723\/ \(pid 111\) still runs: ps cannot name process 111: operation not permitted/);
  await down({ alive: () => false, capture: async () => ({ stdout: "", stderr: "no such process", failed: true }) });
  const stop = () => stopAppiumServer(androidAppiumRuntime, setup.path, { root: setup.example, capture: setup.capture, log: () => {} });
  await mkdir(dirname(setup.path), { recursive: true });
  await writeFile(setup.path, "{");
  await assert.rejects(stop(), SyntaxError);
  await writeFile(setup.path, JSON.stringify(state));
  await assert.rejects(stop(), /Appium ownership record .* was not written by this version of journey-mesh; stop what it names, then remove it/);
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
