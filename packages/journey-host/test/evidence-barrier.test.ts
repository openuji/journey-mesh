import assert from "node:assert/strict";
import test from "node:test";
import fs, { access, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { readRunRecord } from "@openuji/journey-run-record/node";
import { runSuite } from "../src/index.js";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}.mjs`, import.meta.url));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function setup(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "host-evidence-barrier-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const environment = join(root, "environment.mjs");
  const observer = join(root, "observer.mjs");
  await writeFile(environment, `export const journeyMeshPlugin = {
    kind: "environment", parse: options => options,
    create(_options, context) { return { teardown() {
      void context.artifacts.write({ name: "test-held.txt", data: "test evidence", contentType: "text/plain" });
    } }; }
  };`);
  await writeFile(observer, `export const journeyMeshPlugin = {
    kind: "runtime-observer", parse: options => options,
    create(_options, context) { return { start() {}, close() {
      void context.artifacts.write({ name: "diagnostic-held.txt", data: "diagnostic evidence", contentType: "text/plain" });
    } }; }
  };`);
  await writeFile(join(root, "model.json"), JSON.stringify({ journeys: ["task"] }));
  const path = join(root, "mesh.yaml");
  await writeFile(path, stringify({ kind: "suite", outputDir: "results", cleanupTimeoutMs: 200,
    runtimeObserverTimeoutMs: 10, runtimeObservers: [{ use: observer }],
    model: { use: fixture("model") }, modalitySelectors: { basic: { use: fixture("modality-selector") } },
    executors: { web: { use: fixture("executor"), options: { name: "web", log: "events.jsonl" } } },
    tests: { task: { journeys: [{ id: "task", source: "model.json", select: "task", executor: "web" }],
      environment: { use: environment }, inputModes: [{ id: "default", journeys: { task: "basic" } }] } }
  }));
  return { root, path };
}

function holdEvidence(t: test.TestContext) {
  const bothEntered = deferred();
  const release = deferred();
  const finished = deferred();
  const entered = new Set<string>();
  let completed = 0;
  const original = fs.writeFile;
  t.mock.method(fs, "writeFile", async (...args: Parameters<typeof writeFile>) => {
    const path = String(args[0]);
    if (!path.includes("/.journey-work-") || !path.endsWith("held.txt")) return original(...args);
    entered.add(path);
    if (entered.size === 2) bothEntered.resolve();
    await release.promise;
    await original(...args);
    if (++completed === 2) finished.resolve();
  });
  syncBuiltinESMExports();
  t.after(() => { release.resolve(); t.mock.restoreAll(); syncBuiltinESMExports(); });
  return { bothEntered: bothEntered.promise, release, finished: finished.promise };
}

test("the host snapshots final manifests after test and runtime-observer writes drain", async (t) => {
  const f = await setup(t);
  const held = holdEvidence(t);
  let committed = false;
  const pending = runSuite(f.path).then((run) => { committed = true; return run; });
  await held.bothEntered;
  assert.equal(committed, false);
  await assert.rejects(access(join(f.root, "results")));
  held.release.resolve();
  const run = await pending;
  assert.equal(run.ok, true);
  assert.deepEqual(run.tests[0].files.map((file) => file.href), ["tests/task/files/environment/test-held.txt"]);
  assert.deepEqual(run.files.map((file) => file.href), ["diagnostics/observer-01/diagnostic-held.txt"]);
  assert.equal(await readFile(join(f.root, "results", run.tests[0].files[0].href), "utf8"), "test evidence");
  assert.equal(await readFile(join(f.root, "results", run.files[0].href), "utf8"), "diagnostic evidence");
  assert.deepEqual(await readRunRecord(join(f.root, "results")), run);
});

test("accepted diagnostic I/O has a separate drain deadline and cannot replace an existing publication on timeout", async (t) => {
  const f = await setup(t);
  const previous = await runSuite(f.path);
  const held = holdEvidence(t);
  const retention: unknown[] = [];
  const pending = runSuite(f.path, { onCleanupError: (error) => { retention.push(error); } });
  const rejected = assert.rejects(pending, /Workspace evidence sealing exceeded its 200ms timeout/);
  await held.bothEntered;
  await rejected;
  assert.deepEqual(await readRunRecord(join(f.root, "results")), previous);
  assert.equal(retention.length, 1);
  const directories = (await readdir(f.root)).filter((name) => name.startsWith(".journey-work-"));
  assert.equal(directories.length, 1);
  held.release.resolve();
  await held.finished;
  await access(join(f.root, directories[0]));
});

test("host-generated diagnostic writes also remain inside the bounded publication barrier", async (t) => {
  const f = await setup(t);
  await writeFile(join(f.root, "observer.mjs"), `export const journeyMeshPlugin = {
    kind: "runtime-observer", parse: options => options,
    create() { return { start() { throw new Error("observer failed"); }, close() {} }; }
  };`);
  const entered = deferred();
  const release = deferred();
  const finished = deferred();
  const original = fs.writeFile;
  t.mock.method(fs, "writeFile", async (...args: Parameters<typeof writeFile>) => {
    if (!String(args[0]).endsWith("/diagnostics/errors.json")) return original(...args);
    entered.resolve();
    await release.promise;
    await original(...args);
    finished.resolve();
  });
  syncBuiltinESMExports();
  t.after(() => { release.resolve(); t.mock.restoreAll(); syncBuiltinESMExports(); });
  const pending = runSuite(f.path, { onCleanupError() {} });
  const rejected = assert.rejects(pending, /Workspace evidence sealing exceeded its 200ms timeout/);
  await entered.promise;
  await rejected;
  release.resolve();
  await finished.promise;
  await assert.rejects(access(join(f.root, "results")));
});
