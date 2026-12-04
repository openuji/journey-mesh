import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownershipPath, readJsonRecord, writeJsonRecord, type PartState } from "@openuji/journey-plugin/node";
import { parseIosPool, type IosAcquisition, type iosUp, type IosRuntimeTarget } from "@openuji/journey-toolkit-ios";
import { iosPoolService } from "../src/simulator/plugin.js";

const pins = { deviceType: "iPhone 17", runtime: "26.2" };

/** A configuration directory and a claims directory of its own, so no test claims a simulator in the real home folder. */
async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "ios-pool-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const claims = join(root, "claims");
  const live = new Set<string>(), booted: string[] = [], released: string[] = [];
  const device = (target: IosRuntimeTarget): IosAcquisition =>
    ({ udid: `UDID-${target.simulator}`, simulator: target.simulator, deviceType: target.deviceType, runtime: target.runtime, platformVersion: target.runtime, owned: true });
  const ports = {
    up: (async ({ target }) => { booted.push(target.simulator); live.add(target.simulator); return device(target); }) as typeof iosUp,
    release: async (acquired: IosAcquisition) => { released.push(acquired.simulator); live.delete(acquired.simulator); },
    running: async (acquired: IosAcquisition): Promise<PartState> => live.has(acquired.simulator) ? "running" : "absent"
  };
  const service = (config: string, options: Record<string, unknown>, overrides: Partial<typeof ports> = {}) =>
    iosPoolService(root, parseIosPool({ ...pins, ...options }), { configPath: join(root, config), componentId: "devices" } as never, { ...ports, ...overrides }, claims);
  const record = (config = "mesh.yaml") => ownershipPath(join(root, config), "devices");
  return { root, claims, live, booted, released, device, service, record };
}

/** As if the process holding the use lock had exited, as `journey-mesh services up` does once its services run. */
async function holderExits(path: string): Promise<void> {
  const child = spawn(process.execPath, ["-e", ""]);
  await once(child, "exit");
  await writeJsonRecord(`${path}.lock`, { ...await readJsonRecord<object>(`${path}.lock`), pid: child.pid });
}

test("a failed simulator pool start shuts down the simulators it recorded, in reverse order, and leaves no record or claim", async (t) => {
  const pool = await setup(t);
  const service = pool.service("mesh.yaml", { devices: { alice: { simulator: "alice" }, bob: { simulator: "bob" }, carol: { simulator: "carol" } } }, {
    up: (async ({ target, onStarted }) => {
      pool.booted.push(target.simulator);
      await onStarted?.(pool.device(target));
      if (target.simulator === "bob") throw new Error("boot failure");
      return pool.device(target);
    }) as typeof iosUp
  });
  await assert.rejects(service.start({}), /^Error: boot failure$/);
  assert.deepEqual(pool.booted, ["alice", "bob"]);
  assert.deepEqual(pool.released, ["bob", "alice"], "the simulator whose boot was requested is shut down too");
  assert.equal(await readJsonRecord(pool.record()), undefined);
  assert.deepEqual(await readdir(pool.claims), []);
});

test("a running simulator pool is reused under the same configuration: its record and environment stay, and only a stop ends it", async (t) => {
  const pool = await setup(t);
  const owner = await pool.service("mesh.yaml", { simulator: "alice" }).start({});
  const record = await readJsonRecord(pool.record());
  await holderExits(pool.record());
  const reuser = await pool.service("mesh.yaml", { simulator: "alice" }).start({});
  assert.deepEqual(pool.booted, ["alice"], "a running pool is not booted again");
  assert.deepEqual(reuser.outputs, owner.outputs);
  assert.deepEqual(reuser.provenance, owner.provenance);
  await reuser.release();
  assert.deepEqual(pool.released, []);
  assert.deepEqual(await readJsonRecord(pool.record()), record);
  assert.match(await readFile(join(pool.root, ".runtime/ios.env"), "utf8"), /UDID-alice/);
  await owner.release();
  assert.deepEqual(pool.released, ["alice"]);
  assert.equal(await readJsonRecord(pool.record()), undefined);
  await assert.rejects(readFile(join(pool.root, ".runtime/ios.env")), /ENOENT/);
});

test("a recorded simulator pool started with another runtime is refused; one that runs only in part, or none, is shut down and booted again", async (t) => {
  const pool = await setup(t);
  const pair = { devices: { alice: { simulator: "alice" }, bob: { simulator: "bob" } } };
  await pool.service("mesh.yaml", pair).start({});
  await holderExits(pool.record());
  const changed = /iOS simulator pool recorded in .*: its configuration changed since it was started; stop it with journey-mesh services down/;
  await assert.rejects(pool.service("mesh.yaml", { ...pair, runtime: "26.1" }).start({}), changed);
  await assert.rejects(pool.service("mesh.yaml", { simulator: "carol" }).start({}), changed);
  assert.deepEqual(pool.released, []);

  pool.live.delete("bob");
  await pool.service("mesh.yaml", pair).start({});
  assert.deepEqual(pool.released, ["bob", "alice"], "the pool that runs in part is shut down before it boots again");
  await holderExits(pool.record());
  pool.live.clear();
  const rebooted = await pool.service("mesh.yaml", pair).start({});
  assert.deepEqual(pool.released, ["bob", "alice", "bob", "alice"], "a pool that runs none is shut down before it boots again");
  assert.deepEqual(rebooted.provenance, { alice: { simulator: "alice", ...pins }, bob: { simulator: "bob", ...pins } });
});

test("a simulator belongs to one configuration at a time: another fails and names its record, until the record is stopped", async (t) => {
  const pool = await setup(t);
  const first = await pool.service("first.yaml", { simulator: "alice" }).start({});
  await assert.rejects(pool.service("second.yaml", { simulator: "alice" }).start({}),
    /Simulator alice is claimed by another configuration \(record: .*\); stop it with journey-mesh services down, or remove .*claims\/.* if that record is gone/);
  assert.deepEqual(pool.booted, ["alice"], "the second configuration boots nothing");
  await first.release();
  await pool.service("second.yaml", { simulator: "alice" }).start({});
  assert.deepEqual(pool.booted, ["alice", "alice"]);
});
