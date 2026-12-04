import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJsonRecord, readJsonRecord, writeJsonRecord } from "../src/node.js";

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
