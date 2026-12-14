import assert from "node:assert/strict";
import test from "node:test";
import { immutableSnapshot, type JourneyMeasurement } from "@journey-mesh/core";
import { runRecordVersion, testRecordFormat, type SuiteRun, type TestRecord } from "@journey-mesh/run-record";
import { buildTestModel, compareMeasurements, inferPairings, validatePairings } from "../src/index.js";
import { suiteRun } from "./fixtures.js";

function suite(testId: string, inputModeId: string, value: number): SuiteRun {
  const runId = `${testId}-run`;
  const metric: JourneyMeasurement = { id: "custom/effort", label: "Custom effort", method: "custom-provider", unit: "gesture", aggregation: "count", status: "available", value, scope: { runId, executionId: "execution", inputModeId, operationIds: [] } };
  return immutableSnapshot(suiteRun([{ format: testRecordFormat, version: runRecordVersion, id: testId, ok: true, segments: [], views: {}, plan: { id: "plan", operations: [] },
    result: { resourceDisposition: { kind: "released" }, ok: true, runId, plan: { id: "plan" }, assessments: [{ kind: "applicable", inputMode: { id: inputModeId } }], executions: [{ executionId: "execution", inputModeId, outcome: { kind: "passed" } }], evidence: { executions: [] }, errors: [] },
    observers: [{ id: "third-party-observer", kind: "unfamiliar", measurements: [metric], evidence: { proof: true }, errors: [] }], observerErrors: [], files: [] }]));
}
const explicit = [{ id: "same-purpose", baseline: { test: "old-journey", inputMode: "mouse" }, candidate: { test: "new-journey", inputMode: "touch" } }];

test("pairings are inferred from equal test and input mode IDs; different IDs need explicit pairings", () => {
  const same = inferPairings(suite("task", "mouse", 1), suite("task", "mouse", 2));
  assert.deepEqual(same.map((pairing) => [pairing.baseline.test, pairing.candidate.inputMode]), [["task", "mouse"]]);
  const different = inferPairings(suite("old-journey", "mouse", 1), suite("new-journey", "touch", 2));
  assert.equal(different.length, 2);
  assert.ok(different.every((pairing) => !pairing.baseline.test || !pairing.candidate.test));
  assert.throws(() => validatePairings([{ ...explicit[0], candidate: { test: "missing", inputMode: "touch" } }], { baseline: suite("old-journey", "mouse", 1), candidate: suite("new-journey", "touch", 2) }), /Unknown candidate selection/);
  assert.throws(() => validatePairings([explicit[0], explicit[0]], { baseline: null, candidate: null }), /Duplicate pairing/);
});

test("unfamiliar provider metrics compare across different tests and input modes using explicit pairings", () => {
  const subjects = { baseline: suite("old-journey", "mouse", 6), candidate: suite("new-journey", "touch", 2) };
  const rows = compareMeasurements(validatePairings(explicit, subjects), subjects);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].delta, -4);
  assert.equal(rows[0].observer, "third-party-observer");
});

test("partial and incompatible measurements retain values without calculated deltas", () => {
  const subjects = structuredClone({ baseline: suite("old-journey", "mouse", 6), candidate: suite("new-journey", "touch", 2) });
  const metric = subjects.candidate.tests[0].observers[0].measurements[0] as { method: string; status: JourneyMeasurement["status"] };
  metric.method = "another-method";
  assert.equal(compareMeasurements(explicit, subjects)[0].status, "incompatible");
  assert.equal(compareMeasurements(explicit, subjects)[0].delta, null);
  metric.status = "partial";
  assert.equal(compareMeasurements(explicit, subjects)[0].status, "partial");
});

test("a test failing only because of a plan check surfaces that failure in TestModel.failures", () => {
  const stateOp = {
    id: "state-1", sequence: 0, kind: "state" as const, actorId: "actor", touchpointId: "web",
    entry: { id: "entry", stateId: "state-1" }, state: { id: "state-1" }, surface: { id: "surf" },
    target: { expectedMatchCount: 1, bindings: [], observation: { stateId: "state-1", surfaceId: "surf", expectedMatchCount: 1, bindings: [] } }
  };
  const testRecord: TestRecord = {
    format: testRecordFormat, version: runRecordVersion, id: "focus", ok: false, segments: [], views: {},
    plan: { id: "plan", operations: [stateOp], checks: [{ id: "c1", kind: "urn:openuji:check:focus-restore", at: "state-1" }] },
    checkObservers: { c1: "focus-restore" },
    result: {
      resourceDisposition: { kind: "released" as const }, ok: true, runId: "run", plan: { id: "plan" },
      assessments: [{ kind: "applicable" as const, inputMode: { id: "keyboard" } }],
      executions: [{ executionId: "keyboard", inputModeId: "keyboard", outcome: { kind: "passed" as const } }],
      evidence: { executions: [] }, errors: []
    },
    observers: [{
      id: "focus-restore", kind: "focus-restore", measurements: [], evidence: {}, errors: [],
      checks: [{ checkId: "c1", executionId: "keyboard", status: "failed" as const, message: "focus left on body" }]
    }],
    observerErrors: [], files: []
  };
  const model = buildTestModel({ test: testRecord, excludedPhaseIds: [], views: {}, interpreted: [] });
  assert.equal(model.ok, false);
  assert.equal(model.failures.length, 1);
  assert.equal(model.failures[0]!.source, "observer");
  assert.match(model.failures[0]!.message, /focus left on body/);
});

test("a failed step names the fallback the journey went on with, so later steps do not read as ordinary passes", () => {
  const base = { sequence: 0, actorId: "user", touchpointId: "web", entry: { id: "entry", stateId: "a" }, kind: "transition" as const, effects: [] };
  const way = (id: string, label?: string) => ({ id, ...(label ? { label } : {}), transitionId: "t", modality: { id: "pointer" }, steps: [] });
  const operation = (id: string, fallback: ReturnType<typeof way>) => ({
    ...base, id, transition: { id, from: "a", to: "b" }, from: { id: "a", type: "State" as const }, to: { id: "b", type: "State" as const },
    interaction: { kind: "input" as const, requiredInputModalityProfiles: [], materializations: [way("canonical")], fallbacks: [fallback] }
  });
  const error = { name: "Error", message: "focus did not move" };
  const failed = (operationId: string, continuation: object) => ({ operationId, operationKind: "transition" as const, outcome: { kind: "failed" as const, error }, ...continuation });
  const record = suite("task", "keyboard", 1).tests[0]!;
  const testRecord = {
    ...record, ok: false, plan: { id: "plan", operations: [operation("open", way("by-pointer", "Open, by pointer")), operation("save", way("by-walk"))] },
    result: { ...record.result, evidence: { executions: [{ executionId: "execution", inputModeId: "keyboard", operations: [failed("open", { continuedWith: "by-pointer" }), failed("save", { notContinued: "the application may have changed" })] }] } }
  } as TestRecord;
  const model = buildTestModel({ test: testRecord, excludedPhaseIds: [], views: {}, interpreted: [] });
  assert.deepEqual(model.inputModes[0]!.steps.map(({ outcome, continuedWith, notContinued }) => [outcome, continuedWith, notContinued]), [
    ["failed", "Open, by pointer", undefined], ["failed", undefined, "the application may have changed"]
  ]);
});
