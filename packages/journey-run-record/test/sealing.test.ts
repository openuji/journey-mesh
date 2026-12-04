import assert from "node:assert/strict";
import test from "node:test";
import fs, { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishRun, readRunRecord, sealableEvidenceStore, writeRunRecord, type RunWorkspace, type SuiteRun } from "../src/node.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function temporary(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "evidence-seal-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const run = (): SuiteRun => ({ ok: true, selectedTests: [], startedAt: "start", finishedAt: "finish", errors: [], provenance: {}, files: [], tests: [] });
const input = (data = "complete") => ({ name: "held.txt", data, contentType: "text/plain" });

function holdWrites(t: test.TestContext) {
  const entered = deferred<void>();
  const release = deferred<void>();
  const original = fs.writeFile;
  t.mock.method(fs, "writeFile", async (...args: Parameters<typeof writeFile>) => {
    if (String(args[0]).endsWith("/held.txt")) {
      entered.resolve();
      await release.promise;
    }
    return original(...args);
  });
  syncBuiltinESMExports();
  t.after(() => { release.resolve(); t.mock.restoreAll(); syncBuiltinESMExports(); });
  return { entered: entered.promise, release };
}

test("publication closes factories and drains an accepted overwrite before copying bytes", async (t) => {
  const root = await temporary(t);
  const destination = join(root, "results");
  await writeRunRecord(destination, run());
  let workspace!: RunWorkspace;
  let held!: ReturnType<typeof holdWrites>;
  let store!: ReturnType<RunWorkspace["evidenceStore"]>;
  let committed = false;
  const ready = deferred<void>();
  const pending = publishRun(destination, async (_directory, owner) => {
    workspace = owner;
    store = owner.evidenceStore("files");
    await store.write(input("previous"));
    held = holdWrites(t);
    ready.resolve();
    void store.write(input("replacement"));
    await held.entered;
    return { ...run(), files: store.files };
  }).then((result) => { committed = true; return result; });
  // Wait for the producer to return and automatic sealing to close admission.
  await ready.promise;
  await held.entered;
  const barrier = workspace.seal();
  assert.equal(workspace.seal(), barrier);
  assert.equal(committed, false);
  assert.throws(() => workspace.evidenceStore(), /workspace is sealed/);
  assert.throws(() => workspace.sealableEvidenceStore(), /workspace is sealed/);
  await assert.rejects(store.write(input()), /store is sealed/);
  await assert.rejects(store.read({ href: "files/held.txt" }), /store is sealed/);
  assert.equal((await readRunRecord(destination)).files.length, 0);
  held.release.resolve();
  await pending;
  assert.equal(await readFile(join(destination, "files/held.txt"), "utf8"), "replacement");
  await assert.rejects(access(workspace.directory));
  assert.throws(() => workspace.evidenceStore(), /workspace is sealed/);
});

test("sealing drains rejected reads and validation failures without invalidating evidence", async (t) => {
  const store = sealableEvidenceStore(await temporary(t));
  await assert.rejects(store.store.write({ ...input(), name: "../escape" }));
  const missing = store.store.read({ href: "missing.txt" });
  const rejected = assert.rejects(missing, /ENOENT/);
  const barrier = store.seal();
  assert.equal(store.seal(), barrier);
  await Promise.all([barrier, rejected]);
});

test("a caught content-write failure still invalidates later sealing and retains the workspace", async (t) => {
  const root = await temporary(t);
  const destination = join(root, "results");
  await writeRunRecord(destination, run());
  const held = holdWrites(t);
  let directory = "";
  let retained = "";
  await assert.rejects(publishRun(destination, async (path, workspace) => {
    directory = path;
    const store = workspace.sealableEvidenceStore("files");
    const writing = store.store.write(input());
    const rejected = assert.rejects(writing, /disk failure/);
    await held.entered;
    held.release.reject(new Error("disk failure"));
    await rejected;
    void store.seal(); // The workspace observes this rejection even before its own seal begins.
    return run();
  }, { onCleanupError(error) { retained = String(error); } }), /Workspace evidence sealing failed/);
  assert.match(retained, new RegExp(directory));
  await access(directory);
  assert.deepEqual(await readRunRecord(destination), run());
});

for (const producerFails of [false, true]) {
  test(`a drain timeout retains pending I/O and preserves ${producerFails ? "the producer error" : "the previous publication"}`, async (t) => {
    const root = await temporary(t);
    const destination = join(root, "results");
    await writeRunRecord(destination, run());
    const held = holdWrites(t);
    let workspace!: RunWorkspace;
    let writing!: Promise<unknown>;
    const primary = new Error("primary producer failure");
    const publication = publishRun(destination, async (_path, owner) => {
      workspace = owner;
      writing = owner.evidenceStore("files").write(input());
      await held.entered;
      if (producerFails) throw primary;
      return run();
    }, { sealTimeoutMs: 20, onCleanupError() { throw new Error("reporting failure"); } });
    await assert.rejects(publication, producerFails ? (error) => error === primary : /sealing exceeded its 20ms timeout/);
    await access(workspace.directory);
    assert.deepEqual(await readRunRecord(destination), run());
    held.release.resolve();
    await writing;
    assert.equal(await readFile(join(workspace.directory, "files/held.txt"), "utf8"), "complete");
    await assert.rejects(workspace.seal(), /20ms timeout/);
    await access(workspace.directory);
  });
}

test("invalid seal timeouts fail before workspace creation or producer effects", async (t) => {
  const root = await temporary(t);
  for (const sealTimeoutMs of [0, -1, 1.5, Infinity, 2_147_483_648]) {
    await assert.rejects(publishRun(join(root, "results"), async () => {
      assert.fail("producer must not run");
    }, { sealTimeoutMs }), /sealTimeoutMs must be a positive integer/);
  }
});
