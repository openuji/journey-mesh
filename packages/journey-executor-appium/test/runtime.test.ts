import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { appiumReady } from "../src/runtime/server-lifecycle.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { chmod, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { appiumDown, appiumUp } from "../src/runtime/appium.js";
import { journeyMeshPlugin as iosService } from "../src/runtime/ios-plugin.js";
import { journeyMeshPlugin as androidService } from "../src/runtime/plugin.js";

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "journey-appium-runtime-"));
  const example = join(root, "example");
  const sdk = join(root, "sdk");
  const events: { kind: string; args?: string[]; pid?: number; name?: string }[] = [];
  const live = new Set<number>();
  const put = async (path: string, value = ""): Promise<void> => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, value); };
  await mkdir(example, { recursive: true });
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
  return { root, example, sdk, events, live, capture, foreground, background, alive, signal };
}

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
});

test("managed Appium requires a typed device input", () => {
  for (const plugin of [androidService, iosService]) {
    assert.deepEqual(Object.keys(plugin.inputs ?? {}), ["devices"]);
    assert.deepEqual(Object.keys(plugin.outputs ?? {}), ["server"]);
  }
});

test("an external Appium endpoint verifies readiness under its supplied base path", async (t) => {
  const requests: string[] = [];
  let body: unknown = { value: { ready: true } };
  const server = createServer((request, response) => {
    requests.push(request.method + " " + request.url);
    response.end(JSON.stringify(body));
  }).listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); return new Promise<void>((done) => server.close(() => done())); });
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/wd/hub`;
  assert.equal(await appiumReady(url), true);
  body = {};
  assert.equal(await appiumReady(url), false);
  assert.deepEqual(requests, ["GET /wd/hub/status", "GET /wd/hub/status"]);
});
