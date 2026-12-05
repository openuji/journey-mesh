import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readJsonRecord, writeJsonRecord } from "../src/records.js";

test("atomic cache manifests publish complete generations", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "cache-manifest-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "build.json");
  assert.equal(await readJsonRecord(path), undefined);
  await Promise.all([1, 2].map((generation) => writeJsonRecord(path, { generation })));
  assert.ok([1, 2].includes((await readJsonRecord<{ generation: number }>(path))!.generation));
  assert.deepEqual(await readdir(directory), ["build.json"]);
});
