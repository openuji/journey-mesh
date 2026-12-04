import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertPublishableProvenance,
  sanitizeMessage,
  sanitizeSuiteRun,
  testRecordFormat,
  testRecordHref,
  validateRunRecord,
  validateTestRecord,
  type SuiteRun,
  type TestRecord
} from "../src/index.js";
import { publishRun, readRunRecord, writeRunRecord } from "../src/node.js";

function validTest(id = "task"): TestRecord {
  return {
    format: testRecordFormat,
    version: 3,
    id,
    ok: true,
    segments: [{ id: "seg", journeyId: "j1", executor: "web", view: "map" }],
    views: { map: { format: "journey-map", document: { nodes: [] } } },
    plan: {
      id: "plan-1",
      operations: [{
        id: "op-1",
        sequence: 0,
        kind: "state",
        actorId: "actor",
        touchpointId: "web",
        entry: { id: "entry", stateId: "s1" },
        state: { id: "s1" },
        surface: { id: "surf" },
        target: { expectedMatchCount: 1, bindings: [], observation: { stateId: "s1", surfaceId: "surf", expectedMatchCount: 1, bindings: [] } }
      }]
    },
    result: {
      resourceDisposition: { kind: "released" },
      ok: true,
      runId: "run-1",
      plan: { id: "plan-1" },
      assessments: [{ kind: "applicable", inputMode: { id: "default" } }],
      executions: [{ executionId: "exec-1", inputModeId: "default", outcome: { kind: "passed" } }],
      evidence: {
        executions: [{
          executionId: "exec-1",
          inputModeId: "default",
          operations: [{ operationId: "op-1", operationKind: "state", outcome: { kind: "passed" } }]
        }]
      },
      errors: []
    },
    observers: [{
      id: "obs-1",
      kind: "custom",
      measurements: [{
        id: "m1",
        label: "Metric",
        method: "count",
        unit: "items",
        aggregation: "sum",
        scope: { runId: "run-1", executionId: "exec-1", inputModeId: "default", operationIds: ["op-1"] },
        status: "available",
        value: 1
      }],
      evidence: { checked: true },
      errors: []
    }],
    observerErrors: [],
    files: []
  };
}

function validSuiteRun(tests: readonly TestRecord[] = [validTest()]): SuiteRun {
  return {
    ok: tests.every((item) => item.ok),
    startedAt: "2026-12-04T10:00:00.000Z",
    finishedAt: "2026-12-04T10:01:00.000Z",
    errors: [],
    provenance: { app: { version: "1.0.0" } },
    files: [],
    tests
  };
}

test("validateTestRecord enforces cross-references, finite metrics, no stacks, and testPassed() verdict agreement", () => {
  assert.doesNotThrow(() => validateTestRecord(validTest(), "task"));

  // Dangling view reference
  const badView = structuredClone(validTest());
  (badView.segments[0] as { view: string }).view = "missing";
  assert.throws(() => validateTestRecord(badView), /unknown view missing/);

  // Dangling operation reference in evidence and measurement
  const badEvidenceOp = structuredClone(validTest());
  (badEvidenceOp.result.evidence.executions[0]!.operations[0] as { operationId: string }).operationId = "ghost-op";
  assert.throws(() => validateTestRecord(badEvidenceOp), /unknown operation ghost-op/);

  const badMetricOp = structuredClone(validTest());
  (badMetricOp.observers[0]!.measurements[0]!.scope.operationIds as string[])[0] = "ghost-op";
  assert.throws(() => validateTestRecord(badMetricOp), /unknown operation ghost-op/);

  // Non-finite measurement value
  const badMetricVal = structuredClone(validTest());
  (badMetricVal.observers[0]!.measurements[0] as { value: number }).value = Number.NaN;
  assert.throws(() => validateTestRecord(badMetricVal), /finite number/);

  // Contradictory stored verdict
  const forgedPass = { ...validTest(), ok: false };
  assert.throws(() => validateTestRecord(forgedPass), /contradicts testPassed/);

  // Persisted stack trace rejected on read
  const withStack = {
    ...validTest(),
    ok: false,
    observerErrors: [{ name: "Error", message: "boom", stack: "Error: boom\n at /Users/alice/app.ts:1:1" }]
  };
  assert.throws(() => validateTestRecord(withStack), /must not persist a stack trace/);
});

test("openRunRecord rejects mismatched index verdicts and corrupted run.json records", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "run-record-validate-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeRunRecord(dir, validSuiteRun());

  // Corrupt run.json verdict to disagree with tests/task/run.json
  const runPath = join(dir, "run.json");
  const runJson = JSON.parse(await readFile(runPath, "utf8")) as { ok: boolean; tests: { ok: boolean }[] };
  runJson.ok = false;
  runJson.tests[0]!.ok = false;
  await writeFile(runPath, JSON.stringify(runJson));
  await assert.rejects(readRunRecord(dir), /does not match run\.json/);

  // Corrupt run.json to claim ok: true while having suite errors
  assert.throws(() => validateRunRecord({
    format: "journey-mesh/run",
    version: 3,
    ok: true,
    startedAt: "2026-12-04T10:00:00.000Z",
    finishedAt: "2026-12-04T10:01:00.000Z",
    errors: [{ name: "Error", message: "failed" }],
    provenance: {},
    files: [],
    tests: []
  }), /ok cannot be true/);
});

test("writeRunRecord and publishRun reject non-JSON values before publishing", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "run-record-nonjson-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const badEvidence = validTest();
  (badEvidence.observers[0] as { evidence: unknown }).evidence = { bad: new Map([["a", 1]]) };
  await assert.rejects(writeRunRecord(dir, validSuiteRun([badEvidence])), /not a plain JSON object \(Map\)/);

  const bigIntTest = validTest();
  (bigIntTest.observers[0] as { evidence: unknown }).evidence = { n: 10n };
  await assert.rejects(publishRun(join(dir, "pub"), async () => validSuiteRun([bigIntTest])), /not JSON-serializable \(bigint\)/);
});

test("sanitizeSuiteRun and assertPublishableProvenance enforce publication data governance without corrupting UI prose", () => {
  const msg = sanitizeMessage(
    "Failed at /workspace/proj/secret.env with https://alice:hunter2@api.test and Bearer eyJhbGciOiJIUzI1NiJ9 while visiting /home/files to Reset password",
    { redactPaths: ["/workspace/proj"] }
  );
  assert.equal(msg.includes("hunter2"), false);
  assert.equal(msg.includes("eyJhbGciOiJIUzI1NiJ9"), false);
  assert.equal(msg.includes("/workspace/proj"), false);
  assert.match(msg, /\[path\]/);
  assert.match(msg, /https:\/\/\[redacted\]@api\.test/);
  assert.match(msg, /Bearer \[redacted\]/);
  assert.match(msg, /\/home\/files/);
  assert.match(msg, /Reset password/);

  const longMessage = sanitizeMessage("x".repeat(3000));
  assert.ok(longMessage.endsWith("… [truncated]"));
  assert.ok(longMessage.length < 2100);

  assert.throws(() => assertPublishableProvenance({ dbPassword: "x", password: "y" }), /forbidden secret or runtime-path key/);
  assert.throws(() => assertPublishableProvenance({ env_file: "relative.env" }), /forbidden secret or runtime-path key/);
  assert.throws(() => assertPublishableProvenance({ buildPath: "/Users/alice/app" }), /absolute local filesystem paths/);
  assert.throws(() => assertPublishableProvenance({ url: "https://user:pass@example.test" }), /credentials or private keys/);

  const runWithStack = validSuiteRun([{
    ...validTest(),
    ok: false,
    observerErrors: [{ name: "Error", message: "boom at file:///Users/alice/test.ts", stack: "Error: boom\n at /Users/alice/test.ts:1" }]
  }]);
  const sanitized = sanitizeSuiteRun(runWithStack);
  assert.equal("stack" in sanitized.tests[0]!.observerErrors[0]!, false);
  assert.equal(sanitized.tests[0]!.observerErrors[0]!.message, "boom at [path]");
  assert.doesNotThrow(() => validateTestRecord(sanitized.tests[0]!, "task"));
  assert.equal(testRecordHref("task"), "tests/task/run.json");
});
