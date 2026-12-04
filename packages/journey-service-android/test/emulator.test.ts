import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownershipPath, readJsonRecord, writeJsonRecord, type PartState } from "@openuji/journey-plugin/node";
import { androidDeviceState, parseAndroidPool, type AndroidAcquisition, type androidUp, type AndroidRuntimeTarget } from "@openuji/journey-toolkit-android";
import { androidPoolService } from "../src/emulator/plugin.js";

const pins = {
  api: 35, image: "system-images;android-35;google_apis;x86_64",
  localImages: { "darwin-arm64": "system-images;android-35;google_apis;arm64-v8a" }, deviceProfile: "pixel_6"
};

/** A configuration directory and a claims directory of its own, so no test claims a device in the real home folder. */
async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "android-pool-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const claims = join(root, "claims");
  const live = new Set<string>(), booted: string[] = [], released: string[] = [];
  let serial = 0;
  const device = (target: AndroidRuntimeTarget): AndroidAcquisition =>
    ({ serial: `emulator-${5554 + 2 * serial++}`, avd: target.avd, sdk: "/sdk", image: target.image, pid: 100 + serial, reversePorts: [] });
  const ports = {
    up: (async ({ target }) => { booted.push(target.avd); live.add(target.avd); return device(target); }) as typeof androidUp,
    release: async (acquired: AndroidAcquisition) => { released.push(acquired.avd); live.delete(acquired.avd); },
    running: async (acquired: AndroidAcquisition): Promise<PartState> => live.has(acquired.avd) ? "running" : "absent"
  };
  const service = (config: string, options: Record<string, unknown>, overrides: Partial<typeof ports> = {}) =>
    androidPoolService(root, parseAndroidPool({ ...pins, ...options }), { configPath: join(root, config), componentId: "devices" } as never, { ...ports, ...overrides }, claims);
  const record = (config = "mesh.yaml") => ownershipPath(join(root, config), "devices");
  return { root, claims, live, booted, released, device, service, record };
}

/** The pid of a process that has exited. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""]);
  await once(child, "exit");
  return child.pid!;
}

/** As if the process holding the use lock had exited, as `journey-mesh services up` does once its services run. */
async function holderExits(path: string): Promise<void> {
  await writeJsonRecord(`${path}.lock`, { ...await readJsonRecord<object>(`${path}.lock`), pid: await deadPid() });
}

test("a failed pool start stops the devices it recorded, in reverse order, and leaves no record or claim", async (t) => {
  const pool = await setup(t);
  const service = pool.service("mesh.yaml", { devices: { alice: { avd: "alice" }, bob: { avd: "bob" }, carol: { avd: "carol" } } }, {
    up: (async ({ target, onStarted }) => {
      pool.booted.push(target.avd);
      const device = pool.device(target);
      await onStarted?.(device);
      if (target.avd === "bob") throw new Error("boot failure");
      return device;
    }) as typeof androidUp
  });
  await assert.rejects(service.start({}), /^Error: boot failure$/);
  assert.deepEqual(pool.booted, ["alice", "bob"]);
  assert.deepEqual(pool.released, ["bob", "alice"], "the device spawned before its boot failed is stopped too");
  assert.equal(await readJsonRecord(pool.record()), undefined);
  assert.deepEqual(await readdir(pool.claims), [], "its claims are dropped");
});

test("a failed pool start whose stop fails too keeps the spawned device recorded as unconfirmed, and the next start stops it", async (t) => {
  const pool = await setup(t);
  const spawning = (async ({ target, onStarted }) => {
    pool.booted.push(target.avd);
    await onStarted?.(pool.device(target));
    throw new Error("Timed out waiting for emulator-5554 to boot");
  }) as typeof androidUp;
  const stopFails = async () => { throw new Error("adb: cannot stop"); };
  await assert.rejects(pool.service("mesh.yaml", { avd: "alice" }, { up: spawning, release: stopFails }).start({}),
    /Android device pool startup failed, and stopping what it started failed; it stays recorded in .* until journey-mesh services down stops it/);
  const kept = await readJsonRecord<{ state: string; resource: { devices: [string, { serial: string; pid: number }][] } }>(pool.record());
  assert.equal(kept?.state, "unconfirmed");
  assert.deepEqual(kept?.resource.devices.map(([name, device]) => [name, device.serial, device.pid]), [["default", "emulator-5554", 101]]);

  const next = await pool.service("mesh.yaml", { avd: "alice" }).start({});
  assert.deepEqual(pool.released, ["alice"], "the unconfirmed device is stopped before the pool boots again");
  assert.deepEqual(next.outputs, { devices: { default: { udid: "emulator-5556", avd: "alice", api: 35 } } });
});

test("a running pool is reused under the same configuration: its record and environment stay, and only a stop ends it", async (t) => {
  const pool = await setup(t);
  const owner = await pool.service("mesh.yaml", { avd: "alice" }).start({});
  const record = await readJsonRecord(pool.record());
  await holderExits(pool.record());
  const reuser = await pool.service("mesh.yaml", { avd: "alice" }).start({});
  assert.deepEqual(pool.booted, ["alice"], "a running pool is not booted again");
  assert.deepEqual(reuser.outputs, owner.outputs);
  assert.deepEqual(reuser.provenance, owner.provenance);
  assert.deepEqual(owner.outputs, { devices: { default: { udid: "emulator-5554", avd: "alice", api: 35 } } });
  await reuser.release();
  assert.deepEqual(pool.released, []);
  assert.deepEqual(await readJsonRecord(pool.record()), record);
  assert.match(await readFile(join(pool.root, ".runtime/android.env"), "utf8"), /emulator-5554/);
  await owner.release();
  assert.deepEqual(pool.released, ["alice"]);
  assert.equal(await readJsonRecord(pool.record()), undefined);
  await assert.rejects(readFile(join(pool.root, ".runtime/android.env")), /ENOENT/);
  await owner.release();
  assert.deepEqual(pool.released, ["alice"], "a confirmed release stays confirmed");
});

test("a recorded pool started with another configuration is refused; one that runs only in part, or not at all, is stopped and booted again", async (t) => {
  const pool = await setup(t);
  const pair = { devices: { alice: { avd: "alice" }, bob: { avd: "bob" } } };
  await pool.service("mesh.yaml", pair).start({});
  const first = await readJsonRecord<{ token: string }>(pool.record());
  await holderExits(pool.record());
  const changed = /Android device pool recorded in .*: its configuration changed since it was started; stop it with journey-mesh services down/;
  await assert.rejects(pool.service("mesh.yaml", { avd: "carol" }).start({}), changed);
  const api36 = { api: 36, image: "system-images;android-36;google_apis;x86_64", localImages: { "darwin-arm64": "system-images;android-36;google_apis;arm64-v8a" } };
  await assert.rejects(pool.service("mesh.yaml", { ...pair, ...api36 }).start({}), changed, "the API level is part of the configuration");
  assert.deepEqual(pool.released, []);

  pool.live.delete("bob");
  const restarted = await pool.service("mesh.yaml", pair).start({});
  assert.deepEqual(pool.released, ["bob", "alice"], "the pool that runs in part is stopped before it boots again");
  assert.notEqual((await readJsonRecord<{ token: string }>(pool.record()))?.token, first?.token);
  assert.deepEqual(restarted.outputs, { devices: { alice: { udid: "emulator-5558", avd: "alice", api: 35 }, bob: { udid: "emulator-5560", avd: "bob", api: 35 } } });

  await holderExits(pool.record());
  pool.live.clear();
  await pool.service("mesh.yaml", pair).start({});
  assert.deepEqual(pool.released, ["bob", "alice", "bob", "alice"], "a pool that runs no device is stopped before it boots again");
  assert.deepEqual(pool.booted, ["alice", "bob", "alice", "bob", "alice", "bob"]);
});

test("a recorded pool whose device ADB lists but cannot name fails the start as unknown, and is neither reused nor stopped", async (t) => {
  const pool = await setup(t);
  await pool.service("mesh.yaml", { avd: "alice" }).start({});
  await holderExits(pool.record());
  const nameFails = async (_command: string, args: readonly string[]) => args[0] === "devices"
    ? { stdout: "List of devices attached\nemulator-5554\tdevice", stderr: "" }
    : { stdout: "", stderr: "adb: connection reset", failed: true };
  await assert.rejects(pool.service("mesh.yaml", { avd: "alice" }, { running: (device) => androidDeviceState(device, { capture: nameFails }) }).start({}),
    /Cannot tell whether Android device pool recorded in .* still runs: ADB cannot name the AVD emulator-5554 runs: adb: connection reset/);
  assert.deepEqual(pool.booted, ["alice"], "nothing is started next to a device whose state is unknown");
  assert.deepEqual(pool.released, [], "nothing is stopped on a guess");
});

test("an AVD belongs to one configuration at a time: another fails and names its record, and a crashed start's claim goes when its record is stopped", async (t) => {
  const pool = await setup(t);
  await pool.service("first.yaml", { avd: "alice" }).start({});
  const claimed = new RegExp(`AVD alice is claimed by another configuration \\(record: ${pool.record("first.yaml").replace(/[.]/g, "\\.")}\\); stop it with journey-mesh services down, or remove .*claims/.* if that record is gone`);
  await assert.rejects(pool.service("second.yaml", { avd: "alice" }).start({}), claimed);
  assert.deepEqual(pool.booted, ["alice"], "the second configuration starts nothing");
  assert.equal(await readJsonRecord(pool.record("second.yaml")), undefined, "and keeps no record");

  // The first start's process dies while it starts: its record still says starting, and its claim stays.
  await writeJsonRecord(pool.record("first.yaml"), { ...await readJsonRecord<object>(pool.record("first.yaml")), state: "starting" });
  await holderExits(pool.record("first.yaml"));
  await assert.rejects(pool.service("second.yaml", { avd: "alice" }).start({}), claimed, "no claim is taken over");
  const again = await pool.service("first.yaml", { avd: "alice" }).start({});
  assert.deepEqual(pool.released, ["alice"], "the crashed start is stopped first");
  await again.release();
  const second = await pool.service("second.yaml", { avd: "alice" }).start({});
  assert.deepEqual(second.outputs, { devices: { default: { udid: "emulator-5558", avd: "alice", api: 35 } } });
  await second.release();
});

test("a pool record an older journey-mesh wrote is refused", async (t) => {
  const pool = await setup(t);
  await writeJsonRecord(pool.record(), { token: "old", devices: [["default", { serial: "emulator-5554", avd: "alice", image: pins.image, sdk: "/sdk", pid: 1, reversePorts: [] }]] });
  await assert.rejects(pool.service("mesh.yaml", { avd: "alice" }).start({}),
    /Android device pool ownership record .* was not written by this version of journey-mesh; stop what it names, then remove it/);
  assert.deepEqual(pool.booted, []);
});
