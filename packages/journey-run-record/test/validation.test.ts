import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runRecordVersion, sanitizeSuiteRun, testPassed, testRecordFormat, type SuiteRun, type TestRecord } from "../src/index.js";
import { publishRun, readRunRecord, writeRunRecord } from "../src/node.js";

function validTest(id = "task"): TestRecord {
  return {
    format: testRecordFormat,
    version: runRecordVersion,
    id,
    ok: true,
    segments: [],
    views: {},
    plan: { id: "plan-1", operations: [] },
    result: {
      resourceDisposition: { kind: "released" },
      ok: true,
      runId: "run-1",
      plan: { id: "plan-1" },
      assessments: [{ kind: "applicable", inputMode: { id: "default" } }],
      executions: [{ executionId: "exec-1", inputModeId: "default", outcome: { kind: "passed" } }],
      evidence: { executions: [] },
      errors: []
    },
    observers: [{ id: "obs-1", kind: "custom", measurements: [], evidence: { checked: true }, errors: [] }],
    observerErrors: [],
    files: []
  };
}

function validSuiteRun(tests: readonly TestRecord[] = [validTest()]): SuiteRun {
  return {
    ok: tests.every((item) => item.ok),
    selectedTests: tests.map((item) => item.id),
    startedAt: "2026-12-04T10:00:00.000Z",
    finishedAt: "2026-12-04T10:01:00.000Z",
    errors: [],
    provenance: { app: { version: "1.0.0" } },
    files: [],
    tests
  };
}

test("readRunRecord enforces verdict agreement and path containment", async (t) => {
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

  // Corrupt test record stored ok to contradict testPassed()
  await writeRunRecord(dir, validSuiteRun());
  const testPath = join(dir, "tests/task/run.json");
  const testJson = JSON.parse(await readFile(testPath, "utf8")) as { ok: boolean; observerErrors: unknown[] };
  testJson.observerErrors.push({ name: "Error", message: "failed" });
  await writeFile(testPath, JSON.stringify(testJson));
  await assert.rejects(readRunRecord(dir), /contradicts testPassed/);
});

test("writeRunRecord and publishRun reject non-JSON data and strip error stacks", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "run-record-nonjson-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const badEvidence = validTest();
  (badEvidence.observers[0] as { evidence: unknown }).evidence = { bad: new Map([["a", 1]]) };
  await assert.rejects(writeRunRecord(dir, validSuiteRun([badEvidence])), /not a plain JSON object \(Map\)/);

  const bigIntTest = validTest();
  (bigIntTest.observers[0] as { evidence: unknown }).evidence = { n: 10n };
  await assert.rejects(publishRun(join(dir, "pub"), async () => validSuiteRun([bigIntTest])), /not JSON-serializable \(bigint\)/);

  const withStack = validSuiteRun([{
    ...validTest(),
    ok: false,
    observerErrors: [{ name: "Error", message: "boom", stack: "Error: boom\n at /Users/alice/app.ts:1" }]
  }]);
  const sanitized = sanitizeSuiteRun(withStack);
  assert.equal("stack" in sanitized.tests[0]!.observerErrors[0]!, false);
  await writeRunRecord(join(dir, "clean"), withStack);
  const saved = await readFile(join(dir, "clean/tests/task/run.json"), "utf8");
  assert.equal(saved.includes('"stack"'), false);
});

test("verdicts are derived at the record boundary, never trusted: a failed execution, a contradicting run ok, or an unrecorded selected test is refused", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "run-record-verdicts-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const failedExecution = { executionId: "exec-1", inputModeId: "default", outcome: { kind: "failed" as const, error: { name: "Error", message: "state failed" } } };

  // A stored result.ok that a failed execution contradicts, kept consistent everywhere else.
  const claimed = validTest();
  await assert.rejects(writeRunRecord(dir, validSuiteRun([{ ...claimed, result: { ...claimed.result, executions: [failedExecution] } }])), /Test record task stored result\.ok \(true\) contradicts runResultPassed\(\)/);
  await writeRunRecord(dir, validSuiteRun());
  const testPath = join(dir, "tests/task/run.json");
  const testJson = JSON.parse(await readFile(testPath, "utf8")) as { result: { executions: unknown[] } };
  testJson.result.executions = [failedExecution];
  await writeFile(testPath, JSON.stringify(testJson));
  await assert.rejects(readRunRecord(dir), /Test record task stored result\.ok \(true\) contradicts runResultPassed\(\)/);

  // A run.json ok that its own suite errors contradict.
  await writeRunRecord(dir, validSuiteRun());
  const runPath = join(dir, "run.json");
  const runJson = JSON.parse(await readFile(runPath, "utf8")) as { ok: boolean; errors: unknown[]; selectedTests: string[] };
  await writeFile(runPath, JSON.stringify({ ...runJson, errors: [{ name: "AbortError", message: "Suite cancelled" }] }));
  await assert.rejects(readRunRecord(dir), /run\.json stored ok \(true\) contradicts suitePassed\(\)/);

  // A selected test that never ran makes the run fail; claiming otherwise is refused, on write and on read.
  await assert.rejects(writeRunRecord(dir, { ...validSuiteRun(), selectedTests: ["task", "never-ran"] }), /Run stored ok \(true\) contradicts suitePassed\(\)/);
  await writeFile(runPath, JSON.stringify({ ...runJson, selectedTests: ["task", "never-ran"] }));
  await assert.rejects(readRunRecord(dir), /run\.json stored ok \(true\) contradicts suitePassed\(\)/);
  await writeFile(runPath, JSON.stringify({ ...runJson, ok: false, selectedTests: ["task", "never-ran"] }));
  assert.equal((await readRunRecord(dir)).ok, false);
  const { selectedTests: _omitted, ...withoutSelection } = runJson;
  await writeFile(runPath, JSON.stringify(withoutSelection));
  await assert.rejects(readRunRecord(dir), /selectedTests must be an array of test IDs/);
});

test("the writer checks result.ok against the executions, as the reader does", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "run-record-result-ok-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // Every execution passed, so the test passes; only the stored result.ok says otherwise.
  const contradicted = validTest();
  await assert.rejects(
    writeRunRecord(dir, validSuiteRun([{ ...contradicted, result: { ...contradicted.result, ok: false } }])),
    /Test record task stored result\.ok \(false\) contradicts runResultPassed\(\)/
  );
  await assert.rejects(readRunRecord(dir), /ENOENT/);
});

test("a test ID selected or recorded twice is refused, on write and on read", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "run-record-duplicates-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // A failing verdict is the one suitePassed() derives, so only the repeated ID is wrong.
  await assert.rejects(writeRunRecord(dir, { ...validSuiteRun(), ok: false, selectedTests: ["task", "task"] }), /Run selects test task more than once/);
  await assert.rejects(writeRunRecord(dir, { ...validSuiteRun([validTest(), validTest()]), ok: false, selectedTests: ["task"] }), /Run records test task more than once/);

  await writeRunRecord(dir, validSuiteRun());
  const runPath = join(dir, "run.json");
  const runJson = JSON.parse(await readFile(runPath, "utf8")) as { ok: boolean; selectedTests: string[]; tests: unknown[] };
  await writeFile(runPath, JSON.stringify({ ...runJson, ok: false, selectedTests: ["task", "task"] }));
  await assert.rejects(readRunRecord(dir), /run\.json selects test task more than once/);
  await writeFile(runPath, JSON.stringify({ ...runJson, ok: false, tests: [...runJson.tests, ...runJson.tests] }));
  await assert.rejects(readRunRecord(dir), /run\.json records test task more than once/);
});

test("plan check verdicts enforce responsible observer, uniqueness, known references, and writer/reader agreement", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "run-record-checks-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stateOp = {
    id: "state-after", sequence: 0, kind: "state" as const, actorId: "a", touchpointId: "web",
    entry: { id: "entry", stateId: "s" }, state: { id: "s" }, surface: { id: "surf" },
    target: { expectedMatchCount: 1, bindings: [], observation: { stateId: "s", surfaceId: "surf", expectedMatchCount: 1, bindings: [] } }
  };
  const check = { id: "check-1", kind: "urn:check:focus", at: "state-after" };
  const checked = (overrides: Partial<TestRecord> = {}): TestRecord => ({
    ...validTest(),
    plan: { id: "plan-1", operations: [stateOp], checks: [check] },
    checkObservers: { "check-1": "obs-1" },
    observers: [{ id: "obs-1", kind: "focus", measurements: [], evidence: {}, errors: [], checks: [{ checkId: "check-1", executionId: "exec-1", status: "passed" }] }],
    ...overrides
  });

  // 1. Passing check round-trips cleanly.
  await writeRunRecord(dir, validSuiteRun([checked()]));
  assert.equal((await readRunRecord(dir)).ok, true);

  // 2. Missing result blocks pass (writer rejects claiming ok: true, reader rejects tampering).
  const missingResult = checked({ observers: [{ id: "obs-1", kind: "focus", measurements: [], evidence: {}, errors: [], checks: [] }] });
  await assert.rejects(writeRunRecord(dir, validSuiteRun([missingResult])), /contradicts testPassed/);
  await writeRunRecord(dir, validSuiteRun([{ ...missingResult, ok: false }]));
  assert.equal((await readRunRecord(dir)).ok, false);
  const testPath = join(dir, "tests/task/run.json");
  const runPath = join(dir, "run.json");
  await writeFile(testPath, JSON.stringify({ ...missingResult, ok: true }));
  await writeFile(runPath, JSON.stringify({ ...JSON.parse(await readFile(runPath, "utf8")), ok: true, tests: [{ id: "task", ok: true, href: "tests/task/run.json" }] }));
  await assert.rejects(readRunRecord(dir), /contradicts testPassed/);

  // 3. Failed result blocks pass.
  const failedCheck = checked({ observers: [{ id: "obs-1", kind: "focus", measurements: [], evidence: {}, errors: [], checks: [{ checkId: "check-1", executionId: "exec-1", status: "failed", message: "focus on body" }] }] });
  await assert.rejects(writeRunRecord(dir, validSuiteRun([failedCheck])), /contradicts testPassed/);

  // 4. Duplicate results for same check & execution block pass.
  const dupResult = checked({
    observers: [{
      id: "obs-1", kind: "focus", measurements: [], evidence: {}, errors: [],
      checks: [
        { checkId: "check-1", executionId: "exec-1", status: "passed" },
        { checkId: "check-1", executionId: "exec-1", status: "passed" }
      ]
    }]
  });
  await assert.rejects(writeRunRecord(dir, validSuiteRun([dupResult])), /contradicts testPassed/);

  // 5. Unauthorized observer result blocks pass EVEN WHEN the responsible observer also passed (F3).
  const unauthorized = checked({
    observers: [
      { id: "obs-1", kind: "focus", measurements: [], evidence: {}, errors: [], checks: [{ checkId: "check-1", executionId: "exec-1", status: "passed" }] },
      { id: "obs-2", kind: "other", measurements: [], evidence: {}, errors: [], checks: [{ checkId: "check-1", executionId: "exec-1", status: "passed" }] }
    ]
  });
  await assert.rejects(writeRunRecord(dir, validSuiteRun([unauthorized])), /contradicts testPassed/);
  await writeRunRecord(dir, validSuiteRun([{ ...unauthorized, ok: false }]));
  const unauthorizedRead = await readRunRecord(dir);
  assert.equal(unauthorizedRead.ok, false);

  // 6. Unknown check (including on a plan with no checks) and unknown execution block pass.
  const unknownOnEmptyPlan: TestRecord = {
    ...validTest(),
    observers: [{ id: "obs-1", kind: "custom", measurements: [], evidence: {}, errors: [], checks: [{ checkId: "rogue", executionId: "exec-1", status: "passed" }] }]
  };
  await assert.rejects(writeRunRecord(dir, validSuiteRun([unknownOnEmptyPlan])), /contradicts testPassed/);
  const unknownExecution = checked({
    observers: [{
      id: "obs-1", kind: "focus", measurements: [], evidence: {}, errors: [],
      checks: [
        { checkId: "check-1", executionId: "exec-1", status: "passed" },
        { checkId: "check-1", executionId: "unknown-exec", status: "passed" }
      ]
    }]
  });
  await assert.rejects(writeRunRecord(dir, validSuiteRun([unknownExecution])), /contradicts testPassed/);

  // 7. Duplicate observer IDs and missing responsible observer output are rejected.
  const dupObservers = checked({
    observers: [
      { id: "obs-1", kind: "focus", measurements: [], evidence: {}, errors: [], checks: [{ checkId: "check-1", executionId: "exec-1", status: "passed" }] },
      { id: "obs-1", kind: "focus", measurements: [], evidence: {}, errors: [] }
    ]
  });
  await assert.rejects(writeRunRecord(dir, validSuiteRun([dupObservers])), /records observer obs-1 more than once/);
  const missingResponsible = checked({ checkObservers: undefined });
  await assert.rejects(writeRunRecord(dir, validSuiteRun([missingResponsible])), /contradicts testPassed/);
  const responsibleMissingOutput = checked({ observers: [] });
  await assert.rejects(writeRunRecord(dir, validSuiteRun([responsibleMissingOutput])), /contradicts testPassed/);

  // 8. Prototype-key check IDs ("constructor", "toString") use own-property lookups safely.
  const protoCheck = { id: "toString", kind: "urn:check:focus", at: "state-after" };
  const protoUnassigned: TestRecord = {
    ...validTest(),
    plan: { id: "plan-1", operations: [stateOp], checks: [protoCheck] },
    checkObservers: {},
    observers: [{ id: "obs-1", kind: "focus", measurements: [], evidence: {}, errors: [], checks: [{ checkId: "toString", executionId: "exec-1", status: "passed" }] }]
  };
  await assert.rejects(writeRunRecord(dir, validSuiteRun([protoUnassigned])), /contradicts testPassed/);

  // 9. B2: writer and reader enforce identical structural validation on check evidence and checkObservers.
  const numericMessage = checked({
    observers: [{
      id: "obs-1", kind: "focus", measurements: [], evidence: {}, errors: [],
      checks: [{ checkId: "check-1", executionId: "exec-1", status: "passed", message: 42 as unknown as string }]
    }]
  });
  assert.equal(testPassed(numericMessage), false);
  await assert.rejects(writeRunRecord(dir, validSuiteRun([numericMessage])), /invalid check result/);
  await assert.rejects(writeRunRecord(dir, validSuiteRun([{ ...numericMessage, ok: false }])), /invalid check result/);
  await assert.rejects(publishRun(join(dir, "pub-bad-msg"), async () => validSuiteRun([numericMessage])), /invalid check result/);

  const nonArrayChecks = checked({
    observers: [{ id: "obs-1", kind: "focus", measurements: [], evidence: {}, errors: [], checks: "bad" as unknown as [] }]
  });
  assert.equal(testPassed(nonArrayChecks), false);
  await assert.rejects(writeRunRecord(dir, validSuiteRun([nonArrayChecks])), /checks must be an array/);

  const badStatus = checked({
    observers: [{
      id: "obs-1", kind: "focus", measurements: [], evidence: {}, errors: [],
      checks: [{ checkId: "check-1", executionId: "exec-1", status: "maybe" as unknown as "passed" }]
    }]
  });
  assert.equal(testPassed(badStatus), false);
  await assert.rejects(writeRunRecord(dir, validSuiteRun([badStatus])), /invalid check result/);

  const blankCheckId = checked({
    observers: [{
      id: "obs-1", kind: "focus", measurements: [], evidence: {}, errors: [],
      checks: [{ checkId: "   ", executionId: "exec-1", status: "passed" }]
    }]
  });
  assert.equal(testPassed(blankCheckId), false);
  await assert.rejects(writeRunRecord(dir, validSuiteRun([blankCheckId])), /invalid check result/);

  const arrayCheckObservers = checked({ checkObservers: [] as unknown as Record<string, string> });
  assert.equal(testPassed(arrayCheckObservers), false);
  await assert.rejects(writeRunRecord(dir, validSuiteRun([arrayCheckObservers])), /checkObservers must be a plain object/);
  await assert.rejects(writeRunRecord(dir, validSuiteRun([{ ...arrayCheckObservers, ok: false }])), /checkObservers must be a plain object/);

  // Tampered check result on disk (numeric message) is also rejected on read with the same structural check.
  await writeRunRecord(dir, validSuiteRun([checked()]));
  const rawTest = JSON.parse(await readFile(testPath, "utf8")) as { observers: [{ checks: [{ message?: unknown }] }] };
  rawTest.observers[0].checks[0].message = 42;
  await writeFile(testPath, JSON.stringify(rawTest));
  await assert.rejects(readRunRecord(dir), /invalid check result/);
});
