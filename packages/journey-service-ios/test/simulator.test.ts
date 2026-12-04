import assert from "node:assert/strict";
import test from "node:test";
import { parseIosPool } from "@openuji/journey-toolkit-ios";

const pins = { deviceType: "iPhone 17", runtime: "26.2" };

test("partial simulator pool startup releases only acquired simulators in reverse order", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { iosPoolService } = await import("../src/simulator/plugin.js");
  const root = await mkdtemp(join(tmpdir(), "ios-pool-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const attempted: string[] = [], released: string[] = [];
  const pool = parseIosPool({ ...pins, devices: { alice: { simulator: "alice" }, bob: { simulator: "bob" }, carol: { simulator: "carol" } } });
  const service = iosPoolService(root, pool, { configPath: join(root, "mesh.yaml"), componentId: "devices" } as never, {
    up: async ({ target }) => {
      attempted.push(target.simulator);
      if (target.simulator === "bob") throw new Error("boot failure");
      return { udid: "UDID-1", simulator: target.simulator, deviceType: target.deviceType, runtime: target.runtime, platformVersion: "26.2", owned: true };
    },
    release: async (device) => { released.push(device.simulator); }
  });
  await assert.rejects(service.start({}), /boot failure/);
  assert.deepEqual(attempted, ["alice", "bob"]);
  assert.deepEqual(released, ["alice"]);
  const { ownershipPath, readJsonRecord } = await import("@openuji/journey-plugin/node");
  assert.equal(await readJsonRecord(ownershipPath(join(root, "mesh.yaml"), "devices")), undefined, "a failed start drops its claim");
});

test("a simulator pool another acquisition runs is borrowed: its record and environment stay, and only the owner's release stops it", async (t) => {
  const { mkdtemp, rm, readFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { ownershipPath, readJsonRecord } = await import("@openuji/journey-plugin/node");
  const { iosPoolService } = await import("../src/simulator/plugin.js");
  const root = await mkdtemp(join(tmpdir(), "ios-pool-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const context = { configPath: join(root, "mesh.yaml"), componentId: "devices" } as never;
  const path = ownershipPath(join(root, "mesh.yaml"), "devices");
  const booted: string[] = [], released: string[] = [];
  const service = iosPoolService(root, parseIosPool({ ...pins, simulator: "alice" }), context, {
    up: async ({ target }) => {
      booted.push(target.simulator);
      return { udid: "SIM-UDID-1", simulator: target.simulator, deviceType: target.deviceType, runtime: target.runtime, platformVersion: "26.2", owned: true };
    },
    release: async (device) => { released.push(device.simulator); },
    running: async (device) => !released.includes(device.simulator)
  });
  const owner = await service.start({});
  const record = await readJsonRecord(path);
  const borrower = await service.start({});
  assert.deepEqual(booted, ["alice"], "a running pool is not booted again");
  assert.deepEqual(borrower.outputs, owner.outputs);
  assert.deepEqual(borrower.provenance, owner.provenance);
  await borrower.release();
  assert.deepEqual(released, []);
  assert.deepEqual(await readJsonRecord(path), record);
  assert.match(await readFile(join(root, ".runtime/ios.env"), "utf8"), /SIM-UDID-1/);
  await owner.release();
  assert.deepEqual(released, ["alice"]);
  assert.equal(await readJsonRecord(path), undefined);
  await assert.rejects(readFile(join(root, ".runtime/ios.env")), /ENOENT/);
});

test("a recorded simulator pool that runs none is reclaimed, and one that runs other simulators or only some is refused", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { iosPoolService } = await import("../src/simulator/plugin.js");
  const root = await mkdtemp(join(tmpdir(), "ios-pool-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const context = { configPath: join(root, "mesh.yaml"), componentId: "devices" } as never;
  const live = new Set<string>(), released: string[] = [];
  const ports = {
    up: async ({ target }: { target: { simulator: string; deviceType: string; runtime: string } }) => {
      live.add(target.simulator);
      return { udid: `UDID-${target.simulator}`, simulator: target.simulator, deviceType: target.deviceType, runtime: target.runtime, platformVersion: "26.2", owned: true };
    },
    release: async (device: { simulator: string }) => { released.push(device.simulator); live.delete(device.simulator); },
    running: async (device: { simulator: string }) => live.has(device.simulator)
  };
  const pair = parseIosPool({ ...pins, devices: { alice: { simulator: "alice" }, bob: { simulator: "bob" } } });
  await iosPoolService(root, pair, context, ports).start({});
  await assert.rejects(iosPoolService(root, parseIosPool({ ...pins, simulator: "carol" }), context, ports).start({}),
    /runs alice=alice, bob=bob, not the configured default=carol; stop it with journey-mesh services down/);
  live.delete("bob");
  await assert.rejects(iosPoolService(root, pair, context, ports).start({}), /iOS simulator pool recorded in .* runs only in part/);
  assert.deepEqual(released, []);
  live.clear();
  await iosPoolService(root, pair, context, ports).start({});
  assert.deepEqual(released, ["bob", "alice"], "the stale pool is released before the new one boots");
});
