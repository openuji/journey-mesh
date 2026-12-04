import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJsonRecord, readJsonRecord, releaseRecorded, startOwnedResource, writeJsonRecord, type OwnedResource } from "../src/node.js";

test("a record is created only where none exists, and replaced only on purpose", async () => {
  const directory = await mkdtemp(join(tmpdir(), "journey-records-"));
  const path = join(directory, "nested", "owner.json");
  await createJsonRecord(path, { token: "first" });
  await assert.rejects(createJsonRecord(path, { token: "second" }), { code: "EEXIST" });
  assert.deepEqual(await readJsonRecord(path), { token: "first" });
  await writeJsonRecord(path, { token: "replaced" });
  assert.deepEqual(await readJsonRecord(path), { token: "replaced" });
  assert.deepEqual(await readdir(join(directory, "nested")), ["owner.json"], "no temporary file is left behind");
});

/** A resource of named parts, each running or not, whose release can be held open or fail, and whose probe can fail to tell. */
function parts(names: readonly string[]) {
  const live = new Set<string>(), released: string[][] = [];
  let gate: Promise<void> | undefined;
  let stopFailure: Error | undefined;
  let unknown: string | undefined;
  const owned: OwnedResource<readonly string[]> = {
    label: "Test pool",
    decode: (value) => Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined,
    running: async (resource) => resource.map((name) => unknown ? { unknown } : live.has(name) ? "running" : "absent"),
    release: async (resource) => {
      await gate;
      if (stopFailure) throw stopFailure;
      released.push([...resource]);
      resource.forEach((name) => live.delete(name));
    }
  };
  /** Starts each part in turn and notes it, as a service does. */
  const startEach = async (note: (resource: readonly string[]) => Promise<void>) => {
    for (const [index, name] of names.entries()) { live.add(name); await note(names.slice(0, index + 1)); }
    return names;
  };
  const start = (path: string, { config = { names }, acquire = startEach }: { config?: unknown; acquire?: typeof startEach } = {}) =>
    startOwnedResource(path, owned, {
      config,
      reuse: async (resource) => ({ outputs: { parts: resource }, provenance: "reused" }),
      acquire: async (note) => { const resource = await acquire(note); return { resource, outputs: { parts: resource }, provenance: "acquired" }; }
    });
  return {
    live, released, owned, start, startEach,
    hold: (until: Promise<void>) => { gate = until; },
    failStops: (error?: Error) => { stopFailure = error; },
    cannotTell: (reason?: string) => { unknown = reason; }
  };
}

const ownerFile = async () => join(await mkdtemp(join(tmpdir(), "journey-ownership-")), "owner.json");
const settle = () => new Promise((done) => setTimeout(done, 10));

/** The pid of a process that has exited. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""]);
  await once(child, "exit");
  return child.pid!;
}

/** The pid of another process that runs until the test ends. */
function livePid(t: TestContext): number {
  const child = spawn("sleep", ["30"], { stdio: "ignore" });
  t.after(() => { child.kill(); });
  return child.pid!;
}

/** As if the process holding the use lock had exited, as `journey-mesh services up` does once its services run. */
async function holderExits(path: string): Promise<void> {
  const lock = await readJsonRecord<object>(`${path}.lock`);
  await writeJsonRecord(`${path}.lock`, { ...lock, pid: await deadPid() });
}

test("a start is recorded as starting before anything starts, notes each part, and is ready once started; a failed start that stops what it noted leaves nothing", async () => {
  const path = await ownerFile();
  const pool = parts(["a", "b"]);
  let proceed!: () => void;
  const noted: unknown[] = [];
  const acquiring = pool.start(path, { acquire: async (note) => {
    noted.push(await readJsonRecord(path));
    await new Promise<void>((done) => { proceed = done; });
    return pool.startEach(note);
  } });
  await settle();
  const [starting] = noted as { state: string; resource?: unknown }[];
  assert.equal(starting?.state, "starting");
  assert.equal(starting?.resource, undefined, "nothing is named before anything starts");
  await assert.rejects(pool.start(path), new RegExp(`Test pool is in use by process ${process.pid} \\(lock: .*owner\\.json\\.lock\\)`));
  proceed();
  const owner = await acquiring;
  assert.equal(owner.provenance, "acquired");
  assert.deepEqual(await readJsonRecord(path), { ...starting, state: "ready", resource: ["a", "b"] });
  await owner.release();
  assert.deepEqual(pool.released, [["a", "b"]]);
  assert.equal(await readJsonRecord(path), undefined);
  assert.equal(await readJsonRecord(`${path}.lock`), undefined, "the release drops the use lock");

  await assert.rejects(pool.start(path, { acquire: async (note) => {
    pool.live.add("a");
    await note(["a"]);
    throw new Error("boot failed");
  } }), /^Error: boot failed$/);
  assert.deepEqual(pool.released, [["a", "b"], ["a"]], "the failed start stops what it noted");
  assert.equal(await readJsonRecord(path), undefined);
  assert.equal(await readJsonRecord(`${path}.lock`), undefined, "a failed start drops the use lock");
});

test("a failed start whose stop fails too keeps its record as unconfirmed, and the next start or services down stops it", async () => {
  const path = await ownerFile();
  const pool = parts(["a"]);
  const crash = (note: (resource: readonly string[]) => Promise<void>) => pool.startEach(note).then(() => { throw new Error("boot failed"); });
  pool.failStops(new Error("stop failed"));
  await assert.rejects(pool.start(path, { acquire: crash }), (error: unknown) => error instanceof AggregateError
    && /Test pool startup failed, and stopping what it started failed; it stays recorded in .*owner\.json until journey-mesh services down stops it/.test(error.message)
    && /boot failed/.test(String(error.errors[0])) && /stop failed/.test(String(error.errors[1])));
  const kept = await readJsonRecord<{ state: string; resource: string[]; reason: string }>(path);
  assert.equal(kept?.state, "unconfirmed");
  assert.deepEqual(kept?.resource, ["a"]);
  assert.equal(kept?.reason, "stop failed");
  assert.equal(await readJsonRecord(`${path}.lock`), undefined);

  pool.failStops();
  const next = await pool.start(path);
  assert.equal(next.provenance, "acquired");
  assert.deepEqual(pool.released, [["a"]], "the next start stops the unconfirmed resource before it starts again");

  pool.failStops(new Error("stop failed"));
  await assert.rejects(next.release(), /^Error: stop failed$/);
  assert.equal((await readJsonRecord<{ state: string }>(path))?.state, "unconfirmed", "a failed release keeps the record");
  assert.equal(await readJsonRecord(`${path}.lock`), undefined, "and drops the use lock");
  pool.failStops();
  await releaseRecorded(path, pool.owned);
  assert.deepEqual(pool.released, [["a"], ["a"]], "services down stops it");
  assert.equal(await readJsonRecord(path), undefined);
});

test("a run cannot use a resource while its release runs, and a release confirms the record still names its start", async () => {
  const path = await ownerFile();
  const pool = parts(["a", "b"]);
  const owner = await pool.start(path);
  let open!: () => void;
  pool.hold(new Promise<void>((done) => { open = done; }));
  const releasing = owner.release();
  await settle();
  const inUse = new RegExp(`Test pool is in use by process ${process.pid} \\(lock: .*owner\\.json\\.lock\\)`);
  await assert.rejects(pool.start(path), inUse);
  await assert.rejects(releaseRecorded(path, pool.owned), inUse);
  open();
  await releasing;
  assert.deepEqual(pool.released, [["a", "b"]]);
  await owner.release();
  assert.deepEqual(pool.released, [["a", "b"]], "a confirmed release stays confirmed");

  const vanished = await pool.start(path);
  await rm(path);
  await assert.rejects(vanished.release(), /Test pool ownership record .*owner\.json is gone; this acquisition's release cannot be confirmed/);
  pool.live.clear();
  const second = await pool.start(path);
  await writeJsonRecord(path, { ...await readJsonRecord<object>(path), token: "another" });
  await assert.rejects(second.release(), /Test pool is now owned by another acquisition; this release cannot be confirmed/);
  assert.deepEqual(pool.released, [["a", "b"]], "another start's resource is not stopped");
});

test("services down fails while another live process uses the resource, a dead holder's lock is taken over, and an owner cannot stop what a reuser uses", async (t) => {
  const path = await ownerFile();
  const pool = parts(["a", "b"]);
  const owner = await pool.start(path);
  const record = await readJsonRecord(path);
  await holderExits(path);
  const reuser = await pool.start(path);
  assert.equal(reuser.provenance, "reused");
  await assert.rejects(owner.release(), new RegExp(`Test pool is in use by process ${process.pid}`));
  await reuser.release();
  assert.deepEqual(pool.released, [], "a reuse never stops what it reused");
  assert.deepEqual(await readJsonRecord(path), record, "nor changes its record");
  assert.equal(await readJsonRecord(`${path}.lock`), undefined, "its release drops the use lock");

  const other = livePid(t);
  await writeJsonRecord(`${path}.lock`, { pid: other, token: "another run" });
  await assert.rejects(releaseRecorded(path, pool.owned), new RegExp(`Test pool is in use by process ${other} \\(lock: .*owner\\.json\\.lock\\)`));
  assert.deepEqual(await readJsonRecord(path), record);
  await writeJsonRecord(`${path}.lock`, { pid: await deadPid(), token: "another run" });
  await releaseRecorded(path, pool.owned);
  assert.deepEqual(pool.released, [["a", "b"]]);
  assert.equal(await readJsonRecord(path), undefined);
  assert.equal(await readJsonRecord(`${path}.lock`), undefined);
});

test("a ready record is reused only whole and under an equal configuration, is stopped and started again when parts are gone, and fails when a probe cannot tell", async () => {
  const path = await ownerFile();
  const pool = parts(["a", "b"]);
  await pool.start(path);
  await holderExits(path);
  await assert.rejects(pool.start(path, { config: { names: ["a", "b"], api: 36 } }),
    /Test pool recorded in .*owner\.json: its configuration changed since it was started; stop it with journey-mesh services down/);
  pool.cannotTell("adb: connection reset");
  await assert.rejects(pool.start(path), /Cannot tell whether Test pool recorded in .*owner\.json still runs: adb: connection reset/);
  pool.cannotTell();
  assert.deepEqual(pool.released, [], "neither a changed configuration nor an unknown state stops anything");

  pool.live.delete("b");
  const restarted = await pool.start(path);
  assert.equal(restarted.provenance, "acquired");
  assert.deepEqual(pool.released, [["a", "b"]], "a pool that runs only in part is stopped before it starts again");
  await restarted.release();
});

test("a record this version did not write is refused, by a start and by services down", async () => {
  const path = await ownerFile();
  const pool = parts(["a"]);
  for (const old of [{ token: "old", devices: [["default", { serial: "emulator-5554" }]], publication: { path: "/x", content: "" } }, { token: "old", resource: ["a"] }]) {
    await writeJsonRecord(path, old);
    await assert.rejects(pool.start(path), /Test pool ownership record .*owner\.json was not written by this version of journey-mesh; stop what it names, then remove it/);
    await assert.rejects(releaseRecorded(path, pool.owned), /was not written by this version/);
  }
  await writeJsonRecord(path, { state: "ready", token: "t", config: {}, claims: [] });
  await assert.rejects(pool.start(path), /was not written by this version/, "a ready record names its resource");
});
