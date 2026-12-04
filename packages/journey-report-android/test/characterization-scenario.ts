/**
 * One recorded journal through every assessment status: checked, superseded by a completed transition,
 * control flow, excluded phase, routed elsewhere, failed capture, failed before collection, and unobserved.
 * `characterization.test.ts` pins the interpretation; the fixture was generated once from this function.
 */
import { testRecordFormat, type TestRecord } from "@openuji/journey-run-record";
import type { RunResult } from "@openuji/journey-runner";
import type { AndroidAccessibilityObserverOutput } from "@openuji/journey-observer-android-accessibility/evidence";
import { journeyMeshInterpreter } from "../src/index.js";

const target = { bindings: [], expectedMatchCount: 1, observation: { bindings: [], stateId: "state", surfaceId: "surface", expectedMatchCount: 1 } };
const state = (id: string, sequence: number) => ({
  id, sequence, kind: "state" as const, actorId: "actor", touchpointId: "device", entry: { id: "entry", stateId: id }, state: { id }, surface: { id: "surface" }, target
});
const transition = (id: string, sequence: number) => ({
  id, sequence, kind: "transition" as const, actorId: "actor", touchpointId: "device", entry: { id: "entry", stateId: "from" },
  transition: { id, from: "from", to: "to" }, from: { id: "from" }, to: { id: "to" }, surface: { id: "surface" }, effects: []
});
const controlFlow = (id: string, sequence: number) => ({
  id, sequence, kind: "control-flow" as const, actorId: "actor", touchpointId: "device", entry: { id: "entry", stateId: "from" }, transition: { id, from: "from", to: "to" }
});
const plans = {
  a: { id: "plan", operations: [state("a-state", 0), transition("a-transition", 1), controlFlow("a-flow", 2), state("a-setup", 3), state("a-routed", 4)] },
  b: { id: "plan", operations: [state("b-metrics", 0), state("b-failed", 1), state("b-missing", 2)] }
};
const execution = (key: keyof typeof plans, inputModeId: string) => ({ runId: "run", executionId: `execution-${key}`, inputMode: { id: inputModeId }, plan: plans[key] });
const base = (key: keyof typeof plans, index: number, inputModeId: string, stage: string) =>
  ({ runId: "run", executionId: `execution-${key}`, inputModeId, operation: plans[key].operations[index], stage });
const checks = [
  { rule: "actionable-label", nodeId: "/0", status: "finding", message: "Potential missing label." },
  { rule: "touch-target-size", nodeId: "/0", status: "finding", message: "Small target." },
  { rule: "actionable-label", nodeId: "/1", status: "passed", message: "Labelled." },
  { rule: "touch-target-size", nodeId: "/2", status: "unassessed", message: "Bounds were not captured." }
];
const captured = { hierarchy: { kind: "captured", value: { nodes: [], artifact: { href: "tests/native/files/android-1.hierarchy.xml" } } }, metrics: { kind: "captured", value: { densityDpi: 320 } }, screenshot: { kind: "captured", value: { href: "tests/native/files/android-1.png" } } };

const journal = [
  { kind: "execution-started", execution: execution("a", "touch") },
  { kind: "operation-observed", evidence: { ...base("a", 0, "touch", "state-asserted"), expectedMatchCount: 1, targets: ["e-1"], ...captured, checks } },
  { kind: "operation-observed", evidence: { ...base("a", 1, "touch", "transition-ready"), expectedMatchCount: 1, targets: ["e-2"], ...captured, checks } },
  { kind: "operation-observed", evidence: { ...base("a", 1, "touch", "transition-completed"), checks: [] } },
  { kind: "operation-observed", evidence: { ...base("a", 2, "touch", "control-flow-recorded"), checks: [] } },
  { kind: "operation-observed", evidence: { ...base("a", 3, "touch", "state-asserted"), notApplicable: { phaseId: "urn:phase:setup", reason: "Phase urn:phase:setup is excluded from accessibility capture." }, checks: [] } },
  { kind: "execution-started", execution: execution("b", "switch") },
  { kind: "operation-observed", evidence: { ...base("b", 0, "switch", "state-asserted"), expectedMatchCount: 1, targets: [], ...captured, metrics: { kind: "failed", error: { name: "Error", message: "metrics unavailable" } }, checks: checks.slice(0, 2) } }
];

const passed = { kind: "passed" } as const;
const failed = { kind: "failed", error: { name: "Error", message: "device disconnected" } } as const;
const attempted = (operationId: string, operationKind: "state" | "transition" | "control-flow", outcome: typeof passed | typeof failed, executor = "@openuji/journey-executor-appium") =>
  ({ operationId, operationKind, executor: { name: executor }, outcome });
const result: RunResult = {
  resourceDisposition: { kind: "released" }, ok: false, runId: "run", plan: { id: "plan" }, errors: [failed.error],
  assessments: [{ kind: "applicable", inputMode: { id: "touch" } }, { kind: "applicable", inputMode: { id: "switch" } }, { kind: "not-applicable", inputMode: { id: "voice" }, reason: "No voice control on this device." }],
  executions: [{ executionId: "execution-a", inputModeId: "touch", outcome: passed }, { executionId: "execution-b", inputModeId: "switch", outcome: failed }],
  evidence: {
    executions: [
      { executionId: "execution-a", inputModeId: "touch", operations: [
        attempted("a-state", "state", passed), attempted("a-transition", "transition", passed), attempted("a-flow", "control-flow", passed),
        attempted("a-setup", "state", passed), attempted("a-routed", "state", passed, "@openuji/journey-executor-playwright")
      ] },
      { executionId: "execution-b", inputModeId: "switch", operations: [attempted("b-metrics", "state", passed), attempted("b-failed", "state", failed)] }
    ]
  }
};

export async function characterize(): Promise<unknown> {
  const output = {
    id: "android-characterization", kind: "android-accessibility", measurements: [], errors: [],
    evidence: { reportId: "android-characterization", createdAt: "2026-12-04T00:00:00.000Z", strict: true, journal }
  } as unknown as AndroidAccessibilityObserverOutput;
  const test = {
    format: testRecordFormat, version: 3, id: "native", ok: false, segments: [], views: {}, plan: plans.a,
    observers: [output], observerErrors: [], files: [], result
  } as unknown as TestRecord;
  const unread = async (): Promise<never> => { throw new Error("The interpreter must not read evidence files"); };
  const interpretation = await journeyMeshInterpreter.interpret({ test, output, read: unread, readJson: unread, excludedPhaseIds: [] }, undefined);
  return JSON.parse(JSON.stringify(interpretation));
}
