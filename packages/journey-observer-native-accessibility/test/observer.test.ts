import assert from "node:assert/strict";
import test from "node:test";
import type { RunResult } from "@openuji/journey-runner";
import {
  isNativeAccessibilityOutput, nativeAccessibilityObserver, type NativeAccessibilityObserverOptions, type NativeHierarchyRules, type NativePlatform
} from "../src/index.js";

// A platform with trivial rules: one node per captured source, and that node always lacks a label.
const platform: NativePlatform<"test"> = Object.freeze({ id: "test", label: "Test", typeName: "Test", executorName: "test-executor" });
const rules: NativeHierarchyRules<readonly string[], { densityDpi?: number }> = {
  redact: (xml) => xml.replace(/secret/g, "[redacted]"),
  parse: (xml) => Object.freeze([xml]),
  check: (nodes) => nodes.map((node) => ({ rule: "actionable-label", nodeId: node, status: "finding", message: "Potential missing label." }))
};
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8R8AAAAASUVORK5CYII=";
const operation = { id: "state-1", sequence: 0, kind: "state" as const, actorId: "actor", touchpointId: "device", entry: { id: "entry", stateId: "state" }, state: { id: "state" }, surface: { id: "surface" }, target: { bindings: [], expectedMatchCount: 0, observation: { bindings: [], stateId: "state", surfaceId: "surface", expectedMatchCount: 0 } } };
const execution = { runId: "run", executionId: "execution", inputMode: { id: "touch" }, plan: { id: "plan", operations: [operation] } };
const session = (overrides: Partial<{ source(): Promise<string>; deviceMetrics(): Promise<{ densityDpi?: number }>; screenshot(): Promise<string> }> = {}) => ({
  async source() { return "<root/>"; }, async deviceMetrics() { return { densityDpi: 160 }; }, async screenshot() { return png; }, ...overrides
});
const result = (outcome: RunResult["executions"][number]["outcome"] = { kind: "passed" }): RunResult => ({
  resourceDisposition: { kind: "released" }, ok: outcome.kind === "passed", runId: "run", plan: { id: "plan" }, errors: [],
  assessments: [{ kind: "applicable", inputMode: { id: "touch" } }],
  executions: [{ executionId: "execution", inputModeId: "touch", outcome }],
  evidence: { executions: [{ executionId: "execution", inputModeId: "touch", operations: [{ operationId: operation.id, operationKind: "state", outcome }] }] }
});
const observer = (options: Partial<NativeAccessibilityObserverOptions> = {}) =>
  nativeAccessibilityObserver(platform, rules, { reportId: "test", screenshots: true, async writeArtifact() { return { href: "tests/native/files/mock" }; }, ...options });

test("excluded phases journal frozen not-applicable evidence without device or artifact I/O", async () => {
  let reads = 0;
  const excluded = observer({ excludedPhaseIds: ["urn:phase:setup"], async writeArtifact() { reads++; throw new Error("artifact write must not run"); } });
  const fail = async (): Promise<never> => { reads++; throw new Error("device read must not run"); };
  await excluded.observeOperation({
    stage: "state-asserted", execution, expectedMatchCount: 1, targets: [],
    operation: { ...operation, id: "setup-state", source: { references: { phaseId: "urn:phase:setup" } } },
    session: { source: fail, deviceMetrics: fail, screenshot: fail }
  });
  assert.equal(reads, 0);
  const fact = excluded.evidence[0];
  if (fact?.kind !== "operation-observed") throw new Error("Missing operation evidence");
  assert.deepEqual(fact.evidence.notApplicable, { phaseId: "urn:phase:setup", reason: "Phase urn:phase:setup is excluded from accessibility capture." });
  assert.ok(Object.isFrozen(fact.evidence) && Object.isFrozen(fact.evidence.notApplicable));
});

test("a journal view is a detached, deeply readonly point-in-time snapshot", async () => {
  const collecting = nativeAccessibilityObserver(platform, { ...rules, parse: (xml) => [xml] }, {
    reportId: "snapshot", async writeArtifact() { return { href: "capture.xml" }; }
  });
  collecting.onExecutionStarted({ execution });
  const first = collecting.evidence;
  await collecting.observeOperation({ stage: "state-asserted", execution, operation, expectedMatchCount: 0, targets: [], session: session() });
  assert.equal(first.length, 1);
  assert.ok(Object.isFrozen(first));
  const fact = collecting.evidence[1];
  if (fact?.kind !== "operation-observed" || fact.evidence.hierarchy?.kind !== "captured") throw new Error("Missing hierarchy");
  const { nodes } = fact.evidence.hierarchy.value;
  assert.ok(Object.isFrozen(nodes));
  if (false) {
    // @ts-expect-error mutable parser output becomes deeply readonly in evidence
    nodes.push("new node");
  }
});

test("native measurements cover the assigned operations even with same-platform siblings", async () => {
  const owned = [operation.id];
  const scoped = observer({ operationIds: owned });
  owned.push("mutated after construction");
  const sibling = { ...operation, id: "sibling" };
  scoped.onExecutionStarted({ execution: { ...execution, plan: { ...execution.plan, operations: [operation, sibling] } } });
  await scoped.observeOperation({ stage: "state-asserted", execution, operation, expectedMatchCount: 0, targets: [], session: session() });
  const output = scoped.output(result());
  assert.deepEqual(output.evidence.operationIds, [operation.id]);
  assert.deepEqual(output.measurements[0]!.scope.operationIds, [operation.id]);
  assert.equal(output.measurements[0]!.status, "available");
});

test("capture records a detached journal, measurements and evidence files, and nothing for presentation", async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { fileEvidenceStore } = await import("@openuji/journey-run-record/node");
  const store = fileEvidenceStore(await mkdtemp(join(tmpdir(), "native-output-")), "tests/native/files");
  const capturing = observer({ writeArtifact: (input) => store.write(input), now: () => "2026-11-19" });
  capturing.onExecutionStarted({ execution });
  await capturing.observeOperation({ stage: "state-asserted", execution, operation, expectedMatchCount: 0, targets: [], session: session({ async source() { return "<root secret/>"; } }) });
  const output = capturing.output(result());
  assert.ok(isNativeAccessibilityOutput(platform, JSON.parse(JSON.stringify(output))));
  assert.deepEqual(Object.keys(output).sort(), ["errors", "evidence", "id", "kind", "measurements"]);
  assert.deepEqual({ kind: output.kind, reportId: output.evidence.reportId, createdAt: output.evidence.createdAt, facts: output.evidence.journal.length }, { kind: "test-accessibility", reportId: "test", createdAt: "2026-11-19", facts: 2 });
  assert.ok(Object.isFrozen(output) && Object.isFrozen(output.evidence.journal) && Object.isFrozen(capturing.evidence));
  assert.deepEqual(store.files.map((file) => [file.contentType, file.scope?.inputModeId]), [["application/xml", "touch"], ["image/png", "touch"]]);
  assert.ok(store.files.every((file) => file.href.startsWith("tests/native/files/test-")));
  const fact = output.evidence.journal[1];
  assert.equal(fact?.kind === "operation-observed" && fact.evidence.hierarchy?.kind === "captured" && fact.evidence.hierarchy.value.nodes[0], "<root [redacted]/>");
});

test("capture failures do not throw during observation and surface as <typeName>CaptureError in output", async () => {
  const failing = observer();
  failing.onExecutionStarted({ execution });
  await failing.observeOperation({ stage: "state-asserted", execution, operation, expectedMatchCount: 0, targets: [], session: session({ async screenshot() { throw new Error("screenshot failed"); } }) });
  const { errors, measurements } = failing.output(result());
  assert.deepEqual(errors.map((error) => [error.name, error.message]), [["TestCaptureError", "Test screenshot capture failed for state-1: screenshot failed"]]);
  assert.equal(measurements[0]?.status, "unavailable");
});

test("aborted observation stops subsequent sequential captures and appends nothing to the journal", async () => {
  const controller = new AbortController();
  let later = 0;
  const aborted = observer();
  aborted.onExecutionStarted({ execution });
  await assert.rejects(aborted.observeOperation({
    stage: "state-asserted", execution, operation, expectedMatchCount: 0, targets: [], signal: controller.signal,
    session: session({
      async source() { controller.abort(new Error("observation timed out")); return "<root/>"; },
      async deviceMetrics() { later++; return {}; },
      async screenshot() { later++; return png; }
    })
  }), /observation timed out/);
  assert.equal(later, 0);
  assert.equal(aborted.evidence.length, 1, "only execution-started should be in the journal");
});

test("strict policy turns findings into a <typeName>StrictError, and measurements follow execution completeness", async () => {
  const strict = observer({ strict: true });
  strict.onExecutionStarted({ execution });
  await strict.observeOperation({ stage: "state-asserted", execution, operation, expectedMatchCount: 0, targets: [], session: session() });
  const passed = strict.output(result());
  assert.deepEqual(passed.errors.map((error) => [error.name, error.message]), [["TestStrictError", "Test hierarchy checks recorded 1 potential finding(s)."]]);
  assert.deepEqual(passed.measurements.map((metric) => [metric.id, metric.label, metric.method, metric.status, metric.value]), [["test/hierarchy-findings", "Test hierarchy findings across checks", "test-hierarchy-heuristics", "available", 1]]);
  const failed = strict.output(result({ kind: "failed", error: { name: "Error", message: "failed" } }));
  assert.equal(failed.measurements[0]?.status, "partial");
  assert.equal(failed.measurements[0]?.reason, "Execution or hierarchy collection did not complete.");
});
