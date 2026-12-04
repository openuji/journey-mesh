import assert from "node:assert/strict";
import test from "node:test";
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

/** A resource of named parts, each running or not, whose release can be held open. */
function parts(names: readonly string[]) {
  const live = new Set<string>(), released: string[][] = [];
  let gate: Promise<void> | undefined;
  const owned: OwnedResource<readonly string[]> = {
    label: "Test pool",
    decode: (value) => Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined,
    running: async (resource) => resource.map((name) => live.has(name)),
    release: async (resource) => { await gate; released.push([...resource]); resource.forEach((name) => live.delete(name)); }
  };
  const start = (path: string, acquire: () => Promise<readonly string[]> = async () => { names.forEach((name) => live.add(name)); return names; }) =>
    startOwnedResource(path, owned, {
      borrow: async (resource) => ({ outputs: { parts: resource }, provenance: "borrowed" }),
      acquire: async () => { const resource = await acquire(); return { resource, outputs: { parts: resource }, provenance: "acquired" }; }
    });
  return { live, released, owned, start, hold: (until: Promise<void>) => { gate = until; } };
}

test("an acquisition claims its record exclusively before it starts anything, and a failed one leaves no claim", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "journey-ownership-")), "owner.json");
  const pool = parts(["a"]);
  let proceed!: () => void;
  const acquiring = pool.start(path, async () => { await new Promise<void>((done) => { proceed = done; }); pool.live.add("a"); return ["a"]; });
  await new Promise((done) => setTimeout(done, 10));
  assert.equal(typeof (await readJsonRecord<{ token: string }>(path))?.token, "string", "the claim exists while the resource starts");
  await assert.rejects(pool.start(path), /Test pool is still being acquired \(record: .*owner\.json\); if no acquisition runs, remove that file/);
  proceed();
  const owner = await acquiring;
  assert.equal(owner.provenance, "acquired");
  await owner.release();

  await assert.rejects(pool.start(path, async () => { throw new Error("boot failed"); }), /boot failed/);
  assert.equal(await readJsonRecord(path), undefined);
});

test("a release holds the release lock, and confirms the record still names its acquisition", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "journey-ownership-")), "owner.json");
  const pool = parts(["a", "b"]);
  const owner = await pool.start(path);
  let open!: () => void;
  pool.hold(new Promise<void>((done) => { open = done; }));
  const releasing = owner.release();
  await new Promise((done) => setTimeout(done, 10));
  await assert.rejects(releaseRecorded(path, pool.owned), /Test pool release is already in progress \(lock: .*owner\.json\.release\.lock\)/);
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
  const record = await readJsonRecord<{ token: string; resource: string[] }>(path);
  await writeJsonRecord(path, { ...record, token: "another" });
  await assert.rejects(second.release(), /Test pool is now owned by another acquisition; this release cannot be confirmed/);
  assert.deepEqual(pool.released, [["a", "b"]], "another acquisition's resource is not released");
  await releaseRecorded(path, pool.owned);
  assert.deepEqual(pool.released, [["a", "b"], ["a", "b"]]);
  assert.equal(await readJsonRecord(path), undefined);
  await releaseRecorded(path, pool.owned);
});

test("a recorded resource is borrowed whole, reclaimed when stale, refused in part, and a record it cannot read is refused", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "journey-ownership-")), "owner.json");
  const pool = parts(["a", "b"]);
  const owner = await pool.start(path);
  const record = await readJsonRecord(path);
  const borrower = await pool.start(path);
  assert.equal(borrower.provenance, "borrowed");
  await borrower.release();
  assert.deepEqual(pool.released, []);
  assert.deepEqual(await readJsonRecord(path), record);

  pool.live.delete("b");
  await assert.rejects(pool.start(path), /Test pool recorded in .*owner\.json runs only in part; stop it with journey-mesh services down/);
  pool.live.clear();
  const reclaimed = await pool.start(path);
  assert.equal(reclaimed.provenance, "acquired");
  assert.deepEqual(pool.released, [["a", "b"]], "the stale resource is released before it is acquired again");
  await assert.rejects(owner.release(), /now owned by another acquisition/);
  await reclaimed.release();

  await writeJsonRecord(path, { token: "old", resource: { devices: 1 } });
  await assert.rejects(pool.start(path), /Test pool ownership record .*owner\.json was not written by this version of journey-mesh; stop what it names, then remove it/);
  await assert.rejects(releaseRecorded(path, pool.owned), /was not written by this version/);
});
