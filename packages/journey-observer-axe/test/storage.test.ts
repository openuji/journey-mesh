import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { executionDescriptor, type JourneyPlan, type RunResult } from "@openuji/journey-runner";
import { fileEvidenceStore } from "@openuji/journey-run-record/node";
import { axeAuditFormat, axeObserver } from "../src/index.js";
import { buildAxeAuditReport } from "../src/audit/audit-report.js";
import type { AxeAuditReport, AxeResults } from "../src/types.js";

test("308 audits are captured once as raw evidence files; the recorded output stays small and references them", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "axe-storage-scale-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const artifacts = fileEvidenceStore(directory, "tests/scale/files");
  const operations = Array.from({ length: 154 }, (_, index) => ({
    id: `state-${index}`, sequence: index, kind: "state" as const, actorId: "actor", touchpointId: "app",
    entry: { id: "entry", stateId: "state-0" }, state: { id: `state-${index}` }, surface: { id: "surface" },
    target: { expectedMatchCount: 1, bindings: [], observation: { stateId: `state-${index}`, surfaceId: "surface", expectedMatchCount: 1, bindings: [] } }
  }));
  const plan: JourneyPlan = { id: "scale-plan", operations };
  const inputModes = ["default", "keyboard"];
  let scanIndex = 0;
  const scan = (): AxeResults => {
    const id = scanIndex++;
    return { url: "https://example.test/", violations: [], incomplete: [], inapplicable: [],
      passes: [{ id: "pass-rule", nodes: Array.from({ length: id < 132 ? 248 : 249 }, (_, index) => ({
        target: [`#node-${index}`], html: `<div data-proof="raw-only-${id}-${index}">${"evidence ".repeat(50)}</div>`, any: [], all: [], none: []
      })) }] } as unknown as AxeResults;
  };
  const observer = axeObserver({ artifacts, reportId: "scale-audits", auditRunner: async (input) => buildAxeAuditReport({
    auditId: input.auditId, metadata: input.metadata, url: "https://example.test/", createdAt: "now", strict: false
  }, [], { pageState: scan(), matchedSurface: scan() }) });
  for (const inputMode of inputModes) {
    const execution = executionDescriptor({ plan, inputMode: { id: inputMode }, runId: "scale", executionId: inputMode });
    observer.onExecutionStarted!({ execution });
    for (const operation of operations) await observer.observeOperation!({ stage: "state-asserted", execution, operation,
      expectedMatchCount: 1, locator: {} as never, page: {} as never });
  }
  const result: RunResult = { resourceDisposition: { kind: "released" }, ok: true, runId: "scale", plan: { id: plan.id }, errors: [],
    assessments: inputModes.map((id) => ({ kind: "applicable", inputMode: { id } })),
    executions: inputModes.map((id) => ({ executionId: id, inputModeId: id, outcome: { kind: "passed" } })),
    evidence: { executions: inputModes.map((id) => ({ executionId: id, inputModeId: id, operations: operations.map((operation) => ({ operationId: operation.id, operationKind: "state", outcome: { kind: "passed" } })) })) }
  };
  const output = observer.output(result);
  assert.equal(scanIndex, 616);
  assert.doesNotMatch(JSON.stringify(output), /raw-only-/);
  assert.ok(JSON.stringify(output).length < 1024 * 1024);
  const rawAudits = artifacts.files.filter((file) => file.format === axeAuditFormat);
  assert.equal(rawAudits.length, 308, "capture persists raw audits without any reporting");
  assert.ok(rawAudits.every((file) => file.href.startsWith("tests/scale/files/") && file.scope?.operationId));
  const raw = JSON.parse(await readFile(join(directory, rawAudits[0].href), "utf8")) as AxeAuditReport;
  assert.equal(raw.scans.pageState.passes[0].nodes.length, 248);
  assert.match(raw.scans.pageState.passes[0].nodes[0].html, /raw-only-0-0/);
  let passingNodes = 0;
  for (const file of rawAudits) passingNodes += ((await readFile(join(directory, file.href), "utf8")).match(/raw-only-/g) ?? []).length;
  assert.equal(passingNodes, 153_252);
});

test("axe audit, artifact write, and screenshot capture failures are recorded in output errors without throwing during execution", async () => {
  const operations = [0, 1, 2].map((index) => ({
    id: `state-${index}`, sequence: index, kind: "state" as const, actorId: "actor", touchpointId: "app",
    entry: { id: "entry", stateId: "state-0" }, state: { id: `state-${index}` }, surface: { id: "surface" },
    target: { expectedMatchCount: 1, bindings: [], observation: { stateId: `state-${index}`, surfaceId: "surface", expectedMatchCount: 1, bindings: [] } }
  }));
  const plan: JourneyPlan = { id: "capture-failures", operations };
  const emptyScan = (): AxeResults => ({ url: "https://example.test/", violations: [], incomplete: [], inapplicable: [], passes: [] }) as unknown as AxeResults;
  let writes = 0;
  const observer = axeObserver({
    reportId: "capture-errors",
    sourceScreenshots: { states: true },
    artifacts: {
      files: [],
      async write(input) {
        writes++;
        if (input.name.includes("state-1") && input.contentType === "application/json") throw new Error("disk full");
        return { name: input.name, href: `files/${input.name}`, contentType: input.contentType };
      },
      async read() { throw new Error("unused"); }
    },
    async auditRunner(input) {
      if (input.auditId.includes("state-0")) throw new Error("axe eval failed");
      return buildAxeAuditReport({ auditId: input.auditId, metadata: input.metadata, url: "https://example.test/", createdAt: "now", strict: false }, [], { pageState: emptyScan(), matchedSurface: emptyScan() });
    }
  });
  const execution = executionDescriptor({ plan, inputMode: { id: "default" }, runId: "run", executionId: "default-01" });
  observer.onExecutionStarted!({ execution });
  for (const operation of operations) {
    await observer.observeOperation!({
      stage: "state-asserted", execution, operation, expectedMatchCount: 1, locator: {} as never,
      page: {
        async screenshot() {
          if (operation.id === "state-2") throw new Error("screenshot timed out");
          return Buffer.from("png");
        }
      } as never
    });
  }
  const result: RunResult = {
    resourceDisposition: { kind: "released" },
    ok: true, runId: "run", plan: { id: plan.id }, errors: [],
    assessments: [{ kind: "applicable", inputMode: { id: "default" } }],
    executions: [{ executionId: "default-01", inputModeId: "default", outcome: { kind: "passed" } }],
    evidence: { executions: [{ executionId: "default-01", inputModeId: "default", operations: operations.map((op) => ({ operationId: op.id, operationKind: "state", outcome: { kind: "passed" } })) }] }
  };
  const output = observer.output(result);
  assert.ok(writes > 0);
  assert.equal(output.measurements[0]!.status, "partial");
  assert.deepEqual(output.errors.map((error) => error.name), ["AxeCaptureError", "AxeCaptureError", "AxeCaptureError"]);
  assert.match(output.errors[0]!.message, /state-0.*axe eval failed/);
  assert.match(output.errors[1]!.message, /state-1.*disk full/);
  assert.match(output.errors[2]!.message, /state-2.*screenshot timed out/);
});

test("missing eligible axe scans produce partial measurement status and aborted invocations never append late evidence", async () => {
  const operations = [0, 1].map((index) => ({
    id: `state-${index}`, sequence: index, kind: "state" as const, actorId: "actor", touchpointId: "app",
    entry: { id: "entry", stateId: "state-0" }, state: { id: `state-${index}` }, surface: { id: "surface" },
    target: { expectedMatchCount: 1, bindings: [], observation: { stateId: `state-${index}`, surfaceId: "surface", expectedMatchCount: 1, bindings: [] } }
  }));
  const plan: JourneyPlan = { id: "coverage-plan", operations };
  const emptyScan = (): AxeResults => ({ url: "https://example.test/", violations: [], incomplete: [], inapplicable: [], passes: [] }) as unknown as AxeResults;
  const controller = new AbortController();
  const observer = axeObserver({
    reportId: "coverage",
    artifacts: {
      files: [],
      async write(input) { return { name: input.name, href: `files/${input.name}`, contentType: input.contentType }; },
      async read() { throw new Error("unused"); }
    },
    async auditRunner(input) {
      if (input.auditId.includes("state-1")) controller.abort(new Error("timed out"));
      return buildAxeAuditReport({ auditId: input.auditId, metadata: input.metadata, url: "https://example.test/", createdAt: "now", strict: false }, [], { pageState: emptyScan(), matchedSurface: emptyScan() });
    }
  });
  const execution = executionDescriptor({ plan, inputMode: { id: "default" }, runId: "run", executionId: "default-01" });
  observer.onExecutionStarted!({ execution });
  await observer.observeOperation!({
    stage: "state-asserted", execution, operation: operations[0]!, expectedMatchCount: 1, locator: {} as never, page: {} as never
  });
  await assert.rejects(
    async () => observer.observeOperation!({
      stage: "state-asserted", execution, operation: operations[1]!, expectedMatchCount: 1, locator: {} as never, page: {} as never, signal: controller.signal
    }),
    /timed out/
  );
  const result: RunResult = {
    resourceDisposition: { kind: "released" },
    ok: true, runId: "run", plan: { id: plan.id }, errors: [],
    assessments: [{ kind: "applicable", inputMode: { id: "default" } }],
    executions: [{ executionId: "default-01", inputModeId: "default", outcome: { kind: "passed" } }],
    evidence: { executions: [{ executionId: "default-01", inputModeId: "default", operations: operations.map((op) => ({ operationId: op.id, operationKind: "state", outcome: { kind: "passed" } })) }] }
  };
  assert.equal(observer.evidence.length, 2, "aborted state-1 observation must not append late evidence");
  const output = observer.output(result);
  assert.ok(output.measurements.every((metric) => metric.status === "partial"), "missing eligible scan must produce partial status, not available");
});
