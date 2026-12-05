import assert from "node:assert/strict";
import test from "node:test";
import { boundIosDevice, iosSimulatorState, iosUp, parseIosTarget, releaseIosDevice, validateIosTarget } from "../src/simctl.js";

const simctlJson = (state: "Shutdown" | "Booted" = "Shutdown", exists = true) => JSON.stringify({
  runtimes: [{ identifier: "com.apple.CoreSimulator.SimRuntime.iOS-26-2", name: "iOS 26.2", version: "26.2", isAvailable: true }],
  devicetypes: [{ identifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17", name: "iPhone 17" }],
  devices: {
    "com.apple.CoreSimulator.SimRuntime.iOS-26-2": exists ? [{
      udid: "SIM-UDID-1",
      name: "journey-mesh-ios",
      state,
      isAvailable: true,
      deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17"
    }] : []
  }
});

test("parseIosTarget and validateIosTarget reject invalid runtime or deviceType combinations", () => {
  const valid = parseIosTarget({ simulator: "journey-mesh-ios", deviceType: "iPhone 17", runtime: "26.2", locale: "en-US" });
  assert.doesNotThrow(() => validateIosTarget(valid));
  assert.throws(() => validateIosTarget({ ...valid, runtime: "com.apple.CoreSimulator.SimRuntime.watchOS-11-0" }), /Invalid iOS simulator runtime/);
  assert.throws(() => validateIosTarget({ ...valid, deviceType: "com.apple.CoreSimulator.SimDeviceType.Apple-Watch-Series-10" }), /not an iPhone or iPad/);
});

test("iosUp creates or boots an owned simulator and shuts it down on release", async () => {
  const calls: string[][] = [];
  const target = parseIosTarget({ simulator: "journey-mesh-ios", deviceType: "iPhone 17", runtime: "26.2", locale: "en-US" });
  const capture = async (_cmd: string, args: readonly string[]) => {
    calls.push([...args]);
    if (args[1] === "list") return { stdout: simctlJson("Shutdown", false), stderr: "" };
    if (args[1] === "create") return { stdout: "CREATED-UDID\n", stderr: "" };
    return { stdout: "", stderr: "" };
  };
  const acquired = await iosUp({ target, hostPlatform: "darwin", capture, log: () => {} });
  assert.equal(acquired.udid, "CREATED-UDID");
  assert.equal(acquired.owned, true);
  assert.equal(acquired.platformVersion, "26.2");
  assert.ok(calls.some((args) => args[1] === "boot" && args[2] === "CREATED-UDID"));
  assert.ok(calls.some((args) => args[1] === "bootstatus" && args[2] === "CREATED-UDID"));

  await releaseIosDevice(acquired, { capture });
  assert.ok(calls.some((args) => args[1] === "shutdown" && args[2] === "CREATED-UDID"));
});

test("managed startup preserves a previously booted simulator", async () => {
  const calls: string[][] = [];
  const target = parseIosTarget({ simulator: "journey-mesh-ios", deviceType: "iPhone 17", runtime: "26.2" });
  const capture = async (_cmd: string, args: readonly string[]) => {
    calls.push([...args]);
    if (args[1] === "list") return { stdout: simctlJson("Booted", true), stderr: "" };
    return { stdout: "", stderr: "" };
  };
  await assert.rejects(iosUp({ target, hostPlatform: "darwin", capture, log: () => {} }), /already exists/);
  assert.equal(calls.some((args) => args[1] === "shutdown"), false);
});

test("iosUp rejects an existing simulator with mismatched deviceType", async () => {
  const target = parseIosTarget({ simulator: "journey-mesh-ios", deviceType: "iPhone 17", runtime: "26.2" });
  const mismatched = JSON.stringify({
    runtimes: [{ identifier: "com.apple.CoreSimulator.SimRuntime.iOS-26-2", name: "iOS 26.2", version: "26.2", isAvailable: true }],
    devicetypes: [
      { identifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17", name: "iPhone 17" },
      { identifier: "com.apple.CoreSimulator.SimDeviceType.iPad-Pro", name: "iPad Pro" }
    ],
    devices: {
      "com.apple.CoreSimulator.SimRuntime.iOS-26-2": [{
        udid: "SIM-UDID-1",
        name: "journey-mesh-ios",
        state: "Shutdown",
        isAvailable: true,
        deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPad-Pro"
      }]
    }
  });
  await assert.rejects(
    iosUp({ target, hostPlatform: "darwin", capture: async () => ({ stdout: mismatched, stderr: "" }), log: () => {} }),
    /Simulator journey-mesh-ios already exists/
  );
});

test("a release confirms the simulator shut down, and fails while it still runs", async () => {
  const device = { udid: "SIM-UDID-1", simulator: "journey-mesh-ios", deviceType: "iPhone-17", runtime: "iOS-26-2", platformVersion: "26.2", owned: true };
  let state: "Booted" | "Shutdown" = "Booted";
  let exists = true;
  const capture = async (_cmd: string, args: readonly string[]) => {
    if (args[1] === "list") return { stdout: simctlJson(state, exists), stderr: "" };
    if (args[1] === "delete") exists = false;
    return { stdout: "", stderr: "Unable to shutdown device", failed: true };
  };
  assert.equal(await iosSimulatorState(device, { capture }), "running");
  await assert.rejects(releaseIosDevice(device, { capture }), /journey-mesh-ios \(SIM-UDID-1\) did not shut down; it is Booted: Unable to shutdown device/);
  state = "Shutdown";
  assert.equal(await iosSimulatorState(device, { capture }), "absent");
  await releaseIosDevice(device, { capture });
});

test("a simulator in neither Booted nor Shutdown state is unknown, and one simctl no longer lists is absent", async () => {
  const device = { udid: "SIM-UDID-1", simulator: "journey-mesh-ios", deviceType: "iPhone-17", runtime: "iOS-26-2", platformVersion: "26.2", owned: true };
  const listing = (devices: object) => async () => ({ stdout: JSON.stringify({ devices }), stderr: "" });
  assert.deepEqual(await iosSimulatorState(device, { capture: listing({ "iOS-26-2": [{ udid: "SIM-UDID-1", name: "journey-mesh-ios", state: "Shutting Down" }] }) }),
    { unknown: "iOS simulator journey-mesh-ios (SIM-UDID-1) is Shutting Down" });
  assert.equal(await iosSimulatorState(device, { capture: listing({}) }), "absent");
});

test("an external binding selects the supplied UDID and checks its actual runtime and device type", () => {
  const list = JSON.parse(simctlJson("Booted"));
  assert.equal(boundIosDevice(list, "SIM-UDID-1", { runtime: "iOS-26-2", deviceType: "iPhone 17" }).platformVersion, "26.2");
  assert.throws(() => boundIosDevice(list, "other", {}), /not booted/);
  assert.throws(() => boundIosDevice(JSON.parse(simctlJson("Shutdown")), "SIM-UDID-1", {}), /not booted/);
  assert.throws(() => boundIosDevice(list, "SIM-UDID-1", { runtime: "25.2" }), /not installed/);
  assert.throws(() => boundIosDevice(list, "SIM-UDID-1", { deviceType: "iPhone 16" }), /not found/);
});
