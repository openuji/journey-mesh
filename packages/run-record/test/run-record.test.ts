import assert from "node:assert/strict";
import test from "node:test";
import { access, chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openRunRecord, planCheckFailures, runRecordVersion, serviceFilesPrefix, testFailures, testPassed, testRecordFormat, testRecordHref, validateHref, type SuiteRun, type TestRecord } from "../src/index.js";
import { fileEvidenceStore, publishAtomically, publishRun, readRunRecord, runReader, writeRunRecord } from "../src/node.js";

const temporary = (t?: test.TestContext) => mkdtemp(join(tmpdir(), "run-record-")).then((dir) => {
  t?.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
});
function record(id: string, overrides: Partial<TestRecord> = {}): TestRecord {
  return { format: testRecordFormat, version: runRecordVersion, id, ok: true, segments: [], views: {}, plan: { id: "plan", operations: [] }, observers: [], observerErrors: [], files: [],
    result: { resourceDisposition: { kind: "released" }, ok: true, runId: "run", plan: { id: "plan" }, errors: [], assessments: [],
      executions: [{ executionId: "execution", inputModeId: "default", outcome: { kind: "passed" } }], evidence: { executions: [] } }, ...overrides };
}
const run = (tests: readonly TestRecord[]): SuiteRun => ({ ok: true, selectedTests: tests.map((test) => test.id), startedAt: "2026-11-19T10:00:00.000Z", finishedAt: "2026-11-19T10:01:00.000Z", errors: [], provenance: { stack: { version: "1" } }, files: [], tests });

test("a run record round-trips as plain JSON with run-relative evidence", async () => {
  const directory = await temporary();
  const store = fileEvidenceStore(directory, "tests/a%2Eb/files");
  const file = await store.write({ name: "proof.json", data: "{}", contentType: "application/json", format: "fixture/proof", scope: { runId: "run", executionId: "e", inputModeId: "p" } });
  assert.deepEqual(file, { name: "proof.json", href: "tests/a%2Eb/files/proof.json", contentType: "application/json", format: "fixture/proof", scope: { runId: "run", executionId: "e", inputModeId: "p" } });
  await writeRunRecord(directory, run([record("a.b", { files: store.files })]));
  const index = JSON.parse(await readFile(join(directory, "run.json"), "utf8"));
  assert.equal(index.format, "journey-mesh/run");
  assert.deepEqual(index.tests, [{ id: "a.b", ok: true, href: "tests/a%2Eb/run.json" }]);
  assert.equal(testRecordHref("a.b"), "tests/a%2Eb/run.json");
  const saved = await readRunRecord(join(directory, "run.json"));
  assert.deepEqual(saved.tests[0].files, store.files);
  assert.deepEqual(saved.provenance, { stack: { version: "1" } });
  assert.equal(await readFile(join(directory, file.href), "utf8"), "{}");
});

test("publishing replaces an owned directory atomically and drops unregistered output", async (t) => {
  const directory = await temporary(t);
  await writeRunRecord(directory, run([record("previous")]));
  await mkdir(join(directory, "report"), { recursive: true });
  await writeFile(join(directory, "report/report.json"), "{}");
  await writeFile(join(directory, "stray.txt"), "not registered");
  await writeRunRecord(directory, run([record("a")]));
  for (const stale of ["report/report.json", "stray.txt"]) await assert.rejects(access(join(directory, stale)));
  const workspace = await temporary(t);
  await writeFile(join(workspace, "package.json"), "{}");
  await assert.rejects(writeRunRecord(workspace, run([])), /source workspace/);
});

test("evidence stays inside the run directory, including through symlinks", async () => {
  const directory = await temporary();
  await assert.rejects(fileEvidenceStore(directory, "tests/a/files").write({ name: "../../../escape.json", data: "", contentType: "text/plain" }), /inside its store/);
  for (const href of ["../x", "a/../b", "/abs", "a//b", "c:\\x", "a?b"]) assert.throws(() => validateHref(href), /Invalid run record reference/);
  const outside = await temporary();
  await writeFile(join(outside, "secret.txt"), "secret");
  await symlink(join(outside, "secret.txt"), join(directory, "link.txt"));
  await assert.rejects(runReader(directory)("link.txt"), /escapes/);
});

test("the verdict depends on execution, confirmed resource disposal, and observer findings only", () => {
  const failingRun = record("a", { result: { ...record("a").result, ok: false, errors: [{ name: "Error", message: "state failed" }] } });
  assert.equal(testPassed(record("a")), true);
  assert.equal(testPassed(failingRun), false);
  assert.equal(testPassed(record("a", { observerErrors: [{ name: "Error", message: "invalid output" }] })), false);
  const strict = record("a", { observers: [{ id: "axe", kind: "axe", measurements: [], evidence: {}, errors: [{ name: "AxeStrictError", message: "violations" }] }] });
  assert.equal(testPassed(strict), false);
  assert.deepEqual(testFailures(strict).map((error) => error.name), ["AxeStrictError"]);
  const unconfirmed = record("a", {
    result: {
      ...record("a").result,
      ok: true,
      errors: [],
      resourceDisposition: { kind: "unknown", errors: [{ name: "UnconfirmedDisposal", message: "Remote resource may still exist" }] }
    }
  });
  assert.equal(testPassed(unconfirmed), false);
  assert.deepEqual(testFailures(unconfirmed).map((error) => error.name), ["UnconfirmedDisposal"]);
});

test("readers reject other formats and unsupported or mixed run-record versions", async (t) => {
  const directory = await temporary(t);
  await writeFile(join(directory, "run.json"), JSON.stringify({ format: "journey-mesh/report", version: 1 }));
  await assert.rejects(openRunRecord(runReader(directory)), /Expected a Journey Mesh run record/);

  for (const version of [1, 2, 3, 4, 5, 6, 8, undefined]) {
    const dir = await temporary(t);
    const payload: Record<string, unknown> = { format: "journey-mesh/run", tests: [] };
    if (version !== undefined) payload.version = version;
    await writeFile(join(dir, "run.json"), JSON.stringify(payload));
    await assert.rejects(openRunRecord(runReader(dir)), /Unsupported Journey Mesh run record version .*expected version 7/);
  }

  for (const testVersion of [1, 2, 3, 4, 5, 6, 8, undefined]) {
    const dir = await temporary(t);
    await writeRunRecord(dir, run([record("mixed")]));
    const testPath = join(dir, testRecordHref("mixed"));
    const savedTest = JSON.parse(await readFile(testPath, "utf8")) as Record<string, unknown>;
    if (testVersion === undefined) delete savedTest.version;
    else savedTest.version = testVersion;
    await writeFile(testPath, JSON.stringify(savedTest));
    await assert.rejects(readRunRecord(dir), /Unsupported test record version .*for mixed \(expected version 7\)/);
  }
});

test("publishRun isolates live writes in a private workspace, leaves an existing run untouched on failure, and omits stray files", async () => {
  const parent = await temporary();
  const destination = join(parent, "results");
  let firstHref = "";
  await publishRun(destination, async (workDir) => {
    const store = fileEvidenceStore(workDir, "tests/a/files");
    firstHref = (await store.write({ name: "proof.txt", data: "v1", contentType: "text/plain" })).href;
    return run([record("a", { files: store.files })]);
  });
  const originalRunJson = await readFile(join(destination, "run.json"), "utf8");

  // A failure inside produce() or publication leaves v1 untouched and cleans up the workspace.
  await assert.rejects(publishRun(destination, async (workDir) => {
    const store = fileEvidenceStore(workDir, "tests/a/files");
    await store.write({ name: "proof.txt", data: "corrupted", contentType: "text/plain" });
    throw new Error("aborted before publication");
  }), /aborted before publication/);
  assert.equal(await readFile(join(destination, "run.json"), "utf8"), originalRunJson);
  assert.equal(await readFile(join(destination, firstHref), "utf8"), "v1");

  await assert.rejects(publishRun(destination, async () =>
    run([record("a", { files: [{ name: "missing.txt", href: "tests/a/files/missing.txt", contentType: "text/plain" }] })])
  ));
  assert.equal(await readFile(join(destination, "run.json"), "utf8"), originalRunJson);
  assert.equal(await readFile(join(destination, firstHref), "utf8"), "v1");

  await publishRun(destination, async (workDir) => {
    const store = fileEvidenceStore(workDir, "tests/a/files");
    await store.write({ name: "proof.txt", data: "v2", contentType: "text/plain" });
    await writeFile(join(workDir, "stray.txt"), "unregistered");
    return run([record("a", { files: store.files })]);
  });
  assert.equal(await readFile(join(destination, firstHref), "utf8"), "v2");
  await assert.rejects(access(join(destination, "stray.txt")));
  assert.deepEqual((await readdir(dirname(destination))).filter((name) => name.startsWith(".journey-")), []);
});

test("fileEvidenceStore enforces prefix scoping and symlink containment on both write and read", async () => {
  const root = await temporary();
  const outside = await temporary();
  const storeA = fileEvidenceStore(root, "tests/a/files");
  const storeB = fileEvidenceStore(root, "tests/b/files");
  const artifactB = await storeB.write({ name: "other.txt", data: "from-b", contentType: "text/plain" });

  // Reading another component's artifact via storeA is rejected even though it is under the same run root.
  await assert.rejects(storeA.read(artifactB), /inside its store/);
  await assert.rejects(storeA.read({ href: "../escape.txt" }), /Invalid run record reference/);

  // Writing through a symlink escaping storeA's prefix is rejected.
  await mkdir(join(root, "tests/a/files"), { recursive: true });
  await symlink(outside, join(root, "tests/a/files/escape-dir"));
  await assert.rejects(storeA.write({ name: "escape-dir/pwn.txt", data: "nope", contentType: "text/plain" }), /escapes|inside its store/);
  await assert.rejects(access(join(outside, "pwn.txt")));

  // Reading through a symlink inside storeA pointing outside is rejected.
  await writeFile(join(outside, "secret.txt"), "secret");
  await symlink(join(outside, "secret.txt"), join(root, "tests/a/files/link.txt"));
  await assert.rejects(storeA.read({ href: "tests/a/files/link.txt" }), /escapes|inside its store/);

  // A symlink replacing the store prefix and pointing outside the run root is rejected on write and read.
  const externalPrefixRoot = await temporary();
  await mkdir(join(externalPrefixRoot, "tests/a"), { recursive: true });
  await symlink(outside, join(externalPrefixRoot, "tests/a/files"));
  const externalStore = fileEvidenceStore(externalPrefixRoot, "tests/a/files");
  await assert.rejects(externalStore.write({ name: "leak.txt", data: "nope", contentType: "text/plain" }), /escapes/);
  await assert.rejects(access(join(outside, "leak.txt")));
  await assert.rejects(externalStore.read({ href: "tests/a/files/secret.txt" }), /escapes/);

  // A symlink replacing the store prefix and pointing into another component's store is rejected on write and read.
  const crossPrefixRoot = await temporary();
  const siblingStore = fileEvidenceStore(crossPrefixRoot, "tests/b/files");
  await siblingStore.write({ name: "sibling.txt", data: "from-b", contentType: "text/plain" });
  await mkdir(join(crossPrefixRoot, "tests/a"), { recursive: true });
  await symlink(join(crossPrefixRoot, "tests/b/files"), join(crossPrefixRoot, "tests/a/files"));
  const crossStore = fileEvidenceStore(crossPrefixRoot, "tests/a/files");
  await assert.rejects(crossStore.write({ name: "clobber.txt", data: "nope", contentType: "text/plain" }), /escapes/);
  await assert.rejects(access(join(crossPrefixRoot, "tests/b/files/clobber.txt")));
  await assert.rejects(crossStore.read({ href: "tests/a/files/sibling.txt" }), /escapes/);

  // An intermediate prefix directory that is itself a symlink is rejected on write and read.
  const intermediateRoot = await temporary();
  const linkedParent = await temporary();
  await mkdir(join(linkedParent, "files"), { recursive: true });
  await writeFile(join(linkedParent, "files/inside.txt"), "hidden");
  await mkdir(join(intermediateRoot, "tests"), { recursive: true });
  await symlink(linkedParent, join(intermediateRoot, "tests/a"));
  const intermediateStore = fileEvidenceStore(intermediateRoot, "tests/a/files");
  await assert.rejects(intermediateStore.write({ name: "write.txt", data: "nope", contentType: "text/plain" }), /escapes/);
  await assert.rejects(access(join(linkedParent, "files/write.txt")));
  await assert.rejects(intermediateStore.read({ href: "tests/a/files/inside.txt" }), /escapes/);
});

test("publishRun and writeRunRecord refuse unowned non-empty directories without git or npm markers", async (t) => {
  const project = await temporary(t);
  await writeFile(join(project, "mesh.yaml"), "kind: suite\n");
  await writeFile(join(project, "model.json"), "{}");
  await assert.rejects(publishRun(project, async () => run([])), /not owned by Journey Mesh/);
  await assert.rejects(writeRunRecord(project, run([])), /not owned by Journey Mesh/);
  assert.equal(await readFile(join(project, "mesh.yaml"), "utf8"), "kind: suite\n");
  assert.equal(await readFile(join(project, "model.json"), "utf8"), "{}");
});

test("service prefixes encode traversal characters and fileEvidenceStore rejects raw traversal prefixes", async (t) => {
  const root = await temporary(t);
  const encodedPrefix = serviceFilesPrefix("../tests/check/files");
  assert.equal(encodedPrefix, "services/%2E%2E%2Ftests%2Fcheck%2Ffiles");
  const serviceStore = fileEvidenceStore(root, encodedPrefix);
  const written = await serviceStore.write({ name: "info.json", data: "{}", contentType: "application/json" });
  assert.equal(written.href, "services/%2E%2E%2Ftests%2Fcheck%2Ffiles/info.json");
  await assert.rejects(access(join(root, "tests/check/files/info.json")));
  assert.throws(() => fileEvidenceStore(root, "services/../tests/check/files"), /Invalid run record reference/);
});

test("publishAtomically writes a format-independent ownership marker and rejects unmarked directories", async (t) => {
  const parent = await temporary(t);
  const target = join(parent, "published");
  await publishAtomically(target, [], async (staging) => {
    await writeFile(join(staging, "index.html"), "v1");
  });
  const marker = JSON.parse(await readFile(join(target, ".journey-mesh-publication.json"), "utf8"));
  assert.deepEqual(marker, { owner: "journey-mesh", kind: "publication", version: 1 });

  // A previously published directory can be replaced regardless of its payload format.
  await publishAtomically(target, [], async (staging) => {
    await writeFile(join(staging, "index.html"), "v2");
  });
  assert.equal(await readFile(join(target, "index.html"), "utf8"), "v2");

  // A non-empty directory without a publication marker (or legacy run.json) is refused even if it contains a report.json.
  const unmarked = join(parent, "unmarked");
  await mkdir(unmarked, { recursive: true });
  await writeFile(join(unmarked, "report.json"), JSON.stringify({ format: "journey-mesh/report-model", version: 1 }));
  await assert.rejects(publishAtomically(unmarked, [], async () => {}), /not owned by Journey Mesh/);

  // Legacy run directories containing run.json without the new marker remain replaceable.
  const legacy = join(parent, "legacy-run");
  await mkdir(legacy, { recursive: true });
  await writeFile(join(legacy, "run.json"), JSON.stringify({ format: "journey-mesh/run", version: 3 }));
  await publishRun(legacy, async () => run([record("updated")]));
  assert.equal((await readRunRecord(legacy)).tests[0].id, "updated");
});

test("publishRun cleanup callback errors never mask a committed result or a producer failure", async (t) => {
  if (process.getuid?.() === 0) {
    t.skip("chmod cannot deny unlink as root");
    return;
  }
  const parent = await temporary(t);
  const destination = join(parent, "results");
  const lockedDirs: string[] = [];

  const lockWorkspace = async (workDir: string) => {
    const locked = join(workDir, "locked");
    await mkdir(locked, { recursive: true });
    await writeFile(join(locked, "hold.txt"), "keep");
    await chmod(locked, 0o555);
    lockedDirs.push(locked);
  };

  try {
    let reportedPostCommit = false;
    const committed = await publishRun(destination, async (workDir) => {
      await lockWorkspace(workDir);
      return run([record("committed")]);
    }, {
      onCleanupError() {
        reportedPostCommit = true;
        throw new Error("cleanup handler exploded");
      }
    });
    assert.equal(reportedPostCommit, true);
    assert.equal(committed.tests[0].id, "committed");
    assert.equal((await readRunRecord(destination)).tests[0].id, "committed");

    let reportedFailure = false;
    await assert.rejects(publishRun(destination, async (workDir) => {
      await lockWorkspace(workDir);
      throw new Error("primary producer failure");
    }, {
      onCleanupError() {
        reportedFailure = true;
        throw new Error("cleanup handler exploded on failure");
      }
    }), /primary producer failure/);
    assert.equal(reportedFailure, true);
  } finally {
    for (const dir of lockedDirs) await chmod(dir, 0o755).catch(() => {});
  }
});

test("publishRun seals workspace evidence stores so late detached callbacks cannot write or recreate a deleted workspace", async () => {
  const root = await mkdtemp(join(tmpdir(), "journey-sealed-store-"));
  const outputDir = join(root, "results");
  let leakedStore!: import("@journey-mesh/plugin").JourneyArtifactStore;
  let capturedWorkDir = "";
  const run = await publishRun(outputDir, async (workDir, workspace) => {
    capturedWorkDir = workDir;
    leakedStore = workspace.evidenceStore("tests/sealed/files");
    const artifact = await leakedStore.write({ name: "before.txt", data: "ok", contentType: "text/plain" });
    return { ok: true, selectedTests: [], startedAt: "2026-01-01T00:00:00Z", finishedAt: "2026-01-01T00:00:01Z", errors: [], provenance: {}, files: [artifact], tests: [] };
  });
  assert.equal(run.ok, true);
  assert.equal(await readFile(join(outputDir, "tests/sealed/files/before.txt"), "utf8"), "ok");
  await assert.rejects(
    leakedStore.write({ name: "late.txt", data: "too late", contentType: "text/plain" }),
    /Evidence store is sealed/
  );
  await assert.rejects(access(capturedWorkDir), "late write must not recreate the deleted workspace");
});

test("a continuation is accepted only for a failed transition with a declared fallback", async () => {
  const way = (id: string) => ({ id, transitionId: "t", modality: { id: "pointer" }, steps: [{ id: `${id}:step`, kind: "activation" as const }] });
  const operation = {
    id: "t", sequence: 0, kind: "transition" as const, actorId: "user", touchpointId: "web", entry: { id: "entry", stateId: "a" }, effects: [],
    transition: { id: "t", from: "a", to: "b" }, from: { id: "a", type: "State" as const }, to: { id: "b", type: "State" as const },
    interaction: { kind: "input" as const, requiredInputModalityProfiles: [], materializations: [way("canonical")], fallbacks: [way("by-pointer")] }
  };
  const error = { name: "Error", message: "focus did not move" };
  const write = async (continuedWith: string, outcome: { kind: "passed" } | { kind: "failed"; error: typeof error }) => {
    const result = {
      ...record("a").result, ok: false, errors: [error], executions: [{ executionId: "e", inputModeId: "m", outcome: { kind: "failed" as const, error } }],
      evidence: { executions: [{ executionId: "e", inputModeId: "m", operations: [{ operationId: "t", operationKind: "transition" as const, outcome, continuedWith }] }] }
    };
    const directory = await temporary();
    await writeRunRecord(directory, { ...run([record("a", { ok: false, plan: { id: "plan", operations: [operation] }, result })]), ok: false });
    return readRunRecord(directory);
  };
  const read = await write("by-pointer", { kind: "failed", error });
  assert.equal(read.tests[0]!.result.evidence.executions[0]!.operations[0]!.continuedWith, "by-pointer");
  await assert.rejects(write("canonical", { kind: "failed", error }), /continued with canonical, which the plan does not declare as a fallback/);
  await assert.rejects(write("by-pointer", { kind: "passed" }), /continued with by-pointer but did not fail/);
});
