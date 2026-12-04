import assert from "node:assert/strict";
import test from "node:test";
import { parseAndroidPool } from "@openuji/journey-toolkit-android";

const pins = {
  api: 35, image: "system-images;android-35;google_apis;x86_64",
  localImages: { "darwin-arm64": "system-images;android-35;google_apis;arm64-v8a" }, deviceProfile: "pixel_6"
};

test("partial pool startup releases only acquired devices in reverse order", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { androidPoolService } = await import("../src/emulator/plugin.js");
  const root = await mkdtemp(join(tmpdir(), "android-pool-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const attempted: string[] = [], released: string[] = [];
  const pool = parseAndroidPool({ ...pins, devices: { alice: { avd: "alice" }, bob: { avd: "bob" }, carol: { avd: "carol" } } });
  const service = androidPoolService(root, pool, { configPath: join(root, "mesh.yaml"), componentId: "devices" } as never, {
    up: async ({ target }) => { attempted.push(target.avd); if (target.avd === "bob") throw new Error("boot failure"); return { serial: "emulator-5554", avd: target.avd, sdk: "/sdk", image: target.image, reversePorts: [] }; },
    release: async (device) => { released.push(device.avd); }
  });
  await assert.rejects(service.start({}), /boot failure/);
  assert.deepEqual(attempted, ["alice", "bob"]);
  assert.deepEqual(released, ["alice"]);
  const { ownershipPath, readJsonRecord } = await import("@openuji/journey-plugin/node");
  assert.equal(await readJsonRecord(ownershipPath(join(root, "mesh.yaml"), "devices")), undefined, "a failed start drops its claim");
});

test("a pool another acquisition runs is borrowed: its record and environment stay, and only the owner's release stops it", async (t) => {
  const { mkdtemp, rm, readFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { ownershipPath, readJsonRecord } = await import("@openuji/journey-plugin/node");
  const { androidPoolService } = await import("../src/emulator/plugin.js");
  const root = await mkdtemp(join(tmpdir(), "android-pool-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const context = { configPath: join(root, "mesh.yaml"), componentId: "devices" } as never;
  const path = ownershipPath(join(root, "mesh.yaml"), "devices");
  const booted: string[] = [], released: string[] = [];
  const service = androidPoolService(root, parseAndroidPool({ ...pins, avd: "alice" }), context, {
    up: async ({ target }) => { booted.push(target.avd); return { serial: `emulator-${booted.length}`, avd: target.avd, sdk: "/sdk", image: target.image, pid: booted.length, reversePorts: [] }; },
    release: async (device) => { released.push(device.avd); },
    running: async (device) => !released.includes(device.avd)
  });
  const owner = await service.start({});
  const record = await readJsonRecord(path);
  const borrower = await service.start({});
  assert.deepEqual(booted, ["alice"], "a running pool is not booted again");
  assert.deepEqual(borrower.outputs, owner.outputs);
  assert.deepEqual(borrower.provenance, owner.provenance);
  assert.deepEqual(owner.outputs, { devices: { default: { udid: "emulator-1", avd: "alice", api: 35 } } });
  await borrower.release();
  assert.deepEqual(released, []);
  assert.deepEqual(await readJsonRecord(path), record);
  assert.match(await readFile(join(root, ".runtime/android.env"), "utf8"), /emulator-1/);
  await owner.release();
  assert.deepEqual(released, ["alice"]);
  assert.equal(await readJsonRecord(path), undefined);
  await assert.rejects(readFile(join(root, ".runtime/android.env")), /ENOENT/);
  await owner.release();
  assert.deepEqual(released, ["alice"], "a confirmed release stays confirmed");
});

test("a recorded pool that runs no device is reclaimed, and one that runs other devices or only some is refused", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { ownershipPath, readJsonRecord } = await import("@openuji/journey-plugin/node");
  const { androidPoolService } = await import("../src/emulator/plugin.js");
  const root = await mkdtemp(join(tmpdir(), "android-pool-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const context = { configPath: join(root, "mesh.yaml"), componentId: "devices" } as never;
  const path = ownershipPath(join(root, "mesh.yaml"), "devices");
  const live = new Set<string>(), released: string[] = [];
  let serial = 0;
  const ports = {
    up: async ({ target }: { target: { avd: string; image: string } }) => { live.add(target.avd); return { serial: `emulator-${++serial}`, avd: target.avd, sdk: "/sdk", image: target.image, reversePorts: [] }; },
    release: async (device: { avd: string }) => { released.push(device.avd); live.delete(device.avd); },
    running: async (device: { avd: string }) => live.has(device.avd)
  };
  const pair = parseAndroidPool({ ...pins, devices: { alice: { avd: "alice" }, bob: { avd: "bob" } } });
  await androidPoolService(root, pair, context, ports).start({});
  const first = await readJsonRecord<{ token: string }>(path);

  await assert.rejects(androidPoolService(root, parseAndroidPool({ ...pins, avd: "carol" }), context, ports).start({}),
    /runs alice=alice, bob=bob, not the configured default=carol; stop it with journey-mesh services down/);
  live.delete("bob");
  await assert.rejects(androidPoolService(root, pair, context, ports).start({}), /Android device pool recorded in .* runs only in part; stop it with journey-mesh services down/);
  assert.deepEqual(released, []);

  live.clear();
  const reclaimed = await androidPoolService(root, pair, context, ports).start({});
  assert.deepEqual(released, ["bob", "alice"], "the stale pool is released before the new one boots");
  assert.notEqual((await readJsonRecord<{ token: string }>(path))?.token, first?.token);
  assert.deepEqual(reclaimed.outputs, { devices: { alice: { udid: "emulator-3", avd: "alice", api: 35 }, bob: { udid: "emulator-4", avd: "bob", api: 35 } } });
});
