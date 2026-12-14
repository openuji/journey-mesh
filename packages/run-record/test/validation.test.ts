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
  const passCheck = { checkId: "check-1", executionId: "exec-1", status: "passed" as const };
  const focusObserver = (checks: unknown, id = "obs-1", kind = "focus"): TestRecord["observers"][number] => ({
    id, kind, measurements: [], evidence: {}, errors: [], checks: checks as TestRecord["observers"][number]["checks"]
  });
  const checked = (overrides: Partial<TestRecord> = {}): TestRecord => ({
    ...validTest(),
    plan: { id: "plan-1", operations: [stateOp], checks: [check] },
    checkObservers: { "check-1": "obs-1" },
    observers: [focusObserver([passCheck])],
    ...overrides
  });

  // 1. Passing check round-trips cleanly.
  await writeRunRecord(dir, validSuiteRun([checked()]));
  assert.equal((await readRunRecord(dir)).ok, true);

  // 2. Missing result blocks pass (writer rejects claiming ok: true, reader rejects tampering).
  const missingResult = checked({ observers: [focusObserver([])] });
  await assert.rejects(writeRunRecord(dir, validSuiteRun([missingResult])), /contradicts testPassed/);
  await writeRunRecord(dir, validSuiteRun([{ ...missingResult, ok: false }]));
  assert.equal((await readRunRecord(dir)).ok, false);
  const testPath = join(dir, "tests/task/run.json");
  const runPath = join(dir, "run.json");
  await writeFile(testPath, JSON.stringify({ ...missingResult, ok: true }));
  await writeFile(runPath, JSON.stringify({ ...JSON.parse(await readFile(runPath, "utf8")), ok: true, tests: [{ id: "task", ok: true, href: "tests/task/run.json" }] }));
  await assert.rejects(readRunRecord(dir), /contradicts testPassed/);

  // 3. Unauthorized observer result blocks pass EVEN WHEN the responsible observer also passed (F3).
  const unauthorized = checked({ observers: [focusObserver([passCheck]), focusObserver([passCheck], "obs-2", "other")] });
  await assert.rejects(writeRunRecord(dir, validSuiteRun([unauthorized])), /contradicts testPassed/);
  await writeRunRecord(dir, validSuiteRun([{ ...unauthorized, ok: false }]));
  assert.equal((await readRunRecord(dir)).ok, false);

  // 4. Failed, duplicate, unknown, unassigned, missing-output, and prototype-key check violations block pass.
  const rejectedVerdicts: readonly Readonly<{ name: string; record: TestRecord; pattern: RegExp }>[] = [
    { name: "failed check result", record: checked({ observers: [focusObserver([{ ...passCheck, status: "failed", message: "focus on body" }])] }), pattern: /contradicts testPassed/ },
    { name: "duplicate check results", record: checked({ observers: [focusObserver([passCheck, passCheck])] }), pattern: /contradicts testPassed/ },
    { name: "unknown check on empty plan", record: { ...validTest(), observers: [focusObserver([{ checkId: "rogue", executionId: "exec-1", status: "passed" }], "obs-1", "custom")] }, pattern: /contradicts testPassed/ },
    { name: "unknown execution ID", record: checked({ observers: [focusObserver([passCheck, { checkId: "check-1", executionId: "unknown-exec", status: "passed" }])] }), pattern: /contradicts testPassed/ },
    { name: "duplicate observer IDs", record: checked({ observers: [focusObserver([passCheck]), focusObserver([])] }), pattern: /records observer obs-1 more than once/ },
    { name: "missing responsible observer assignment", record: checked({ checkObservers: undefined }), pattern: /contradicts testPassed/ },
    { name: "responsible observer produced no output", record: checked({ observers: [] }), pattern: /contradicts testPassed/ },
    {
      name: "prototype-key check ID unassigned",
      record: {
        ...validTest(),
        plan: { id: "plan-1", operations: [stateOp], checks: [{ id: "toString", kind: "urn:check:focus", at: "state-after" }] },
        checkObservers: {},
        observers: [focusObserver([{ checkId: "toString", executionId: "exec-1", status: "passed" }])]
      },
      pattern: /contradicts testPassed/
    }
  ];
  for (const scenario of rejectedVerdicts) {
    await assert.rejects(writeRunRecord(dir, validSuiteRun([scenario.record])), scenario.pattern, scenario.name);
  }

  // 5. B2: writer and reader enforce identical structural validation on check evidence and checkObservers.
  const malformedCases: readonly Readonly<{
    name: string;
    record: TestRecord;
    pattern: RegExp;
    alsoRejectFalseOk?: boolean;
    alsoRejectPublish?: boolean;
  }>[] = [
    {
      name: "numeric check message",
      record: checked({ observers: [focusObserver([{ ...passCheck, message: 42 }])] }),
      pattern: /invalid check result/,
      alsoRejectFalseOk: true,
      alsoRejectPublish: true
    },
    { name: "non-array observer checks", record: checked({ observers: [focusObserver("bad")] }), pattern: /checks must be an array/ },
    { name: "invalid check status", record: checked({ observers: [focusObserver([{ ...passCheck, status: "maybe" }])] }), pattern: /invalid check result/ },
    { name: "blank checkId", record: checked({ observers: [focusObserver([{ ...passCheck, checkId: "   " }])] }), pattern: /invalid check result/ },
    {
      name: "array checkObservers",
      record: checked({ checkObservers: [] as unknown as Record<string, string> }),
      pattern: /checkObservers must be a plain object/,
      alsoRejectFalseOk: true
    }
  ];
  for (const scenario of malformedCases) {
    assert.equal(testPassed(scenario.record), false, `${scenario.name}: testPassed must be false`);
    await assert.rejects(writeRunRecord(dir, validSuiteRun([scenario.record])), scenario.pattern, `${scenario.name}: writeRunRecord(ok:true)`);
    if (scenario.alsoRejectFalseOk) {
      await assert.rejects(writeRunRecord(dir, validSuiteRun([{ ...scenario.record, ok: false }])), scenario.pattern, `${scenario.name}: writeRunRecord(ok:false)`);
    }
    if (scenario.alsoRejectPublish) {
      await assert.rejects(publishRun(join(dir, "pub-bad-msg"), async () => validSuiteRun([scenario.record])), scenario.pattern, `${scenario.name}: publishRun`);
    }
  }

  // Tampered check result on disk (numeric message) is also rejected on read with the same structural check.
  await writeRunRecord(dir, validSuiteRun([checked()]));
  const rawTest = JSON.parse(await readFile(testPath, "utf8")) as { observers: [{ checks: [{ message?: unknown }] }] };
  rawTest.observers[0].checks[0].message = 42;
  await writeFile(testPath, JSON.stringify(rawTest));
  await assert.rejects(readRunRecord(dir), /invalid check result/);
});

const vertex = { id: "state", type: "State" } as const;
const transitionBase = {
  sequence: 0, kind: "transition", actorId: "actor", touchpointId: "touchpoint",
  entry: { id: "entry", stateId: "state" }, entryBinding: { id: "binding", value: "value" },
  from: vertex, to: vertex, effects: []
} as const;
const keyboard = { id: "observability:keyboard" };
/** A plan containing transitions across orthogonal interaction and observation combinations. */
const allShapes: TestRecord["plan"] = {
  id: "plan-1",
  operations: [
    {
      ...transitionBase, id: "no-input", transition: { id: "no-input", from: "state", to: "state" },
      interaction: { kind: "none" },
      observation: { surface: { id: "surface" }, event: { id: "event" }, bindings: [] }
    },
    {
      ...transitionBase, id: "move", sequence: 1, transition: { id: "move", from: "state", to: "state" },
      interaction: {
        kind: "input",
        requiredInputModalityProfiles: [],
        materializations: [{ id: "by-keyboard", transitionId: "move", modality: keyboard, steps: [{ id: "next", kind: "move", moveKind: { id: "operability:nextStop", type: "focus" as const } }] }]
      }
    }
  ]
};

test("a run record round-trips separated interaction/observation transition plans", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "run-record-shapes-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeRunRecord(dir, validSuiteRun([{ ...validTest(), plan: allShapes }]));
  const stored = JSON.parse(await readFile(join(dir, "tests/task/run.json"), "utf8")) as { version: number };
  assert.equal(stored.version, runRecordVersion);
  const read = await readRunRecord(dir);
  assert.deepEqual(read.tests[0]!.plan, allShapes);
});

test("a recorded transition with malformed interaction or observation is refused, on write and on read", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "run-record-malformed-transition-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [noInput, moved] = allShapes.operations;
  const malformed = { ...allShapes, operations: [noInput!, { ...moved!, interaction: { kind: "input", requiredInputModalityProfiles: [], materializations: [] } }] } as unknown as TestRecord["plan"];
  const expected = /Test record task: Transition operation move declares neither required InputModalityProfiles nor a TransitionMaterialization/;
  await assert.rejects(writeRunRecord(dir, validSuiteRun([{ ...validTest(), plan: malformed }])), expected);

  await writeRunRecord(dir, validSuiteRun([{ ...validTest(), plan: allShapes }]));
  const testPath = join(dir, "tests/task/run.json");
  const saved = JSON.parse(await readFile(testPath, "utf8")) as { plan: { operations: Record<string, unknown>[] } };
  saved.plan.operations[0]!.observation = null;
  await writeFile(testPath, JSON.stringify(saved));
  await assert.rejects(readRunRecord(dir), /Test record task: Transition operation no-input has an observation that is not an object/);
});

test("a recorded operation with contradictory entry opening instructions is refused, on write and on read", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "run-record-entry-opening-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [noInput] = allShapes.operations;
  const opening = { entry: { id: "outer", stateId: "state" }, entryBinding: { id: "outer-binding", value: "outer" } };
  const invalidWrite: TestRecord["plan"] = { id: "plan-1", operations: [{ ...noInput!, opensEntry: false, entryOpening: opening }] };
  await assert.rejects(writeRunRecord(dir, validSuiteRun([{ ...validTest(), plan: invalidWrite }])), /Test record task: Operation no-input names an entry to open but does not open an entry/);

  await writeRunRecord(dir, validSuiteRun([{ ...validTest(), plan: allShapes }]));
  const testPath = join(dir, "tests/task/run.json");
  const saved = JSON.parse(await readFile(testPath, "utf8")) as { plan: { operations: Record<string, unknown>[] } };
  delete saved.plan.operations[0]!.entryBinding;
  saved.plan.operations[0]!.opensEntry = true;
  await writeFile(testPath, JSON.stringify(saved));
  await assert.rejects(readRunRecord(dir), /Test record task: Operation no-input opens an entry but has no entry binding to open/);
});
