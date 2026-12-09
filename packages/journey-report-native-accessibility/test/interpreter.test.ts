import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import type { JourneyObserverOutput } from "@openuji/journey-core";
import { runRecordVersion, testRecordFormat, type TestRecord } from "@openuji/journey-run-record";
import { writeRunRecord } from "@openuji/journey-run-record/node";
import { buildReport, parseReportConfig } from "@openuji/journey-reporter";
import type { NativeAccessibilityReport } from "../src/index.js";

const interpreter = fileURLToPath(new URL("./fixtures/interpreter.ts", import.meta.url));

test("a recorded native journal becomes an evidence report and native node metrics", async () => {
  const directory = await mkdtemp(join(tmpdir(), "report-native-"));
  const operation = (id: string, sequence: number) => ({ id, sequence, kind: "state" as const, actorId: "actor", touchpointId: "device", entry: { id: "entry", stateId: id }, state: { id }, surface: { id: "surface" },
    target: { bindings: [], expectedMatchCount: 0, observation: { bindings: [], stateId: id, surfaceId: "surface", expectedMatchCount: 0 } } });
  const plan = { id: "plan", operations: [operation("checked", 0), operation("missing", 1)] };
  const hierarchy = "tests/native/files/test-1.hierarchy.xml";
  await mkdir(join(directory, "tests/native/files"), { recursive: true });
  await writeFile(join(directory, hierarchy), "<root/>");
  const journal = [
    { kind: "execution-started", execution: { runId: "run", executionId: "execution", plan, inputMode: { id: "touch" } } },
    { kind: "operation-observed", evidence: { runId: "run", executionId: "execution", inputModeId: "touch", operation: plan.operations[0], stage: "state-asserted",
      hierarchy: { kind: "captured", value: { nodes: [], artifact: { href: hierarchy } } }, metrics: { kind: "captured", value: {} }, screenshot: { kind: "not-requested" },
      checks: [{ rule: "actionable-label", nodeId: "/0", status: "finding", message: "Missing label" }, { rule: "touch-target-size", nodeId: "/0", status: "passed", message: "OK" }] } }
  ];
  const output: JourneyObserverOutput = { id: "native", kind: "test-accessibility", measurements: [], errors: [], evidence: { reportId: "native", createdAt: "now", strict: false, journal } };
  const record: TestRecord = { format: testRecordFormat, version: runRecordVersion, id: "native", ok: true, segments: [], views: {}, plan, observers: [output], observerErrors: [],
    files: [{ name: "test-1.hierarchy.xml", href: hierarchy, contentType: "application/xml", scope: { runId: "run", executionId: "execution", inputModeId: "touch", operationId: "checked" } }],
    result: { resourceDisposition: { kind: "released" }, ok: true, runId: "run", plan: { id: "plan" }, errors: [], assessments: [{ kind: "applicable", inputMode: { id: "touch" } }], executions: [{ executionId: "execution", inputModeId: "touch", outcome: { kind: "passed" } }],
      evidence: { executions: [{ executionId: "execution", inputModeId: "touch", operations: [{ operationId: "checked", operationKind: "state", outcome: { kind: "passed" } }] }] } } };
  await writeRunRecord(directory, { ok: true, selectedTests: [record.id], startedAt: "now", finishedAt: "now", errors: [], provenance: {}, files: [], tests: [record] });
  const { model, tests } = await buildReport(directory, { config: parseReportConfig({ report: { interpreters: [{ use: interpreter }] } }) });
  assert.deepEqual(model.errors, []);
  assert.deepEqual(tests[0].inputModes[0].steps.map((step) => step.metrics), [{ kind: "native", findings: 1, passes: 1 }, { kind: "skipped", reason: "No native evidence was collected before execution ended." }]);
  assert.deepEqual(tests[0].inputModes[0].steps[0].files.map((file) => file.href), [hierarchy]);
  assert.equal(tests[0].data[0].format, "journey-mesh/test-accessibility");
  const report = JSON.parse(await readFile(join(directory, tests[0].data[0].href), "utf8")) as NativeAccessibilityReport<"test", { observation?: { hierarchy?: { kind: string } } }>;
  assert.deepEqual(report.summary, { executionCount: 1, notApplicableInputModeCount: 0, checked: 1, skipped: 1, notApplicable: 0, errors: 0, findings: 1, unassessed: 0 });
  assert.deepEqual(report.limits, ["Test heuristics only."]);
  assert.equal(report.items[0].observation?.hierarchy?.kind, "captured");
  const scoped = { ...output, evidence: { reportId: "native", createdAt: "now", strict: false, journal, operationIds: ["checked"] } };
  await writeRunRecord(directory, { ok: true, selectedTests: [record.id], startedAt: "now", finishedAt: "now", errors: [], provenance: {}, files: [], tests: [{ ...record, observers: [scoped] }] });
  const rebuilt = await buildReport(directory, { config: parseReportConfig({ report: { interpreters: [{ use: interpreter }] } }) });
  const scopedReport = JSON.parse(await readFile(join(directory, rebuilt.tests[0].data[0].href), "utf8")) as NativeAccessibilityReport<"test", { status: string }>;
  assert.deepEqual(scopedReport.items.map((item) => item.status), ["checked", "not-applicable"]);
});

test("an output of another kind or without a journal is a report error, not a crash", async () => {
  const { journeyMeshInterpreter } = await import("./fixtures/interpreter.js");
  const unread = async (): Promise<never> => { throw new Error("unexpected read"); };
  const output: JourneyObserverOutput = { id: "broken", kind: "test-accessibility", measurements: [], errors: [], evidence: { reportId: "broken" } };
  assert.throws(() => journeyMeshInterpreter.interpret({ test: {} as TestRecord, output, read: unread, readJson: unread, excludedPhaseIds: [] }, undefined), /Observer broken has no recorded Test journal/);
});
