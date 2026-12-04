/**
 * One deterministic run through every path of the observer: captured, superseded, control flow,
 * excluded phase, routed elsewhere, failed capture, unobserved, and an execution never observed.
 * `characterization.test.ts` pins its JSON; the fixture was generated once from this function.
 */
import type { RunResult } from "@openuji/journey-runner";
import { iosAccessibilityObserver } from "../src/index.js";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8R8AAAAASUVORK5CYII=";
const hierarchy = [
  "<AppiumAUT>",
  '<XCUIElementTypeApplication type="XCUIElementTypeApplication" name="App" visible="true" enabled="true" x="0" y="0" width="393" height="852">',
  '<XCUIElementTypeButton type="XCUIElementTypeButton" name="" label="" visible="true" enabled="true" x="20" y="100" width="32" height="32"/>',
  '<XCUIElementTypeButton type="XCUIElementTypeButton" name="share" label="Share" visible="true" enabled="true" x="20" y="200" width="120" height="44"/>',
  '<XCUIElementTypeSecureTextField type="XCUIElementTypeSecureTextField" label="Password" value="secret" visible="true" enabled="true" x="20" y="300" width="353" height="44"/>',
  "</XCUIElementTypeApplication>",
  "</AppiumAUT>"
].join("");
const metrics = { scale: 3, platformVersion: "26.2" };

const target = { bindings: [], expectedMatchCount: 1, observation: { bindings: [], stateId: "state", surfaceId: "surface", expectedMatchCount: 1 } };
const state = (id: string, sequence: number, phaseId?: string) => ({
  id, sequence, kind: "state" as const, actorId: "actor", touchpointId: "device", entry: { id: "entry", stateId: id },
  state: { id }, surface: { id: "surface" }, target, ...(phaseId ? { source: { references: { phaseId } } } : {})
});
const transition = (id: string, sequence: number) => ({
  id, sequence, kind: "transition" as const, actorId: "actor", touchpointId: "device", entry: { id: "entry", stateId: "from" },
  transition: { id, from: "from", to: "to" }, from: { id: "from" }, to: { id: "to" }, surface: { id: "surface" }, effects: []
});
const controlFlow = (id: string, sequence: number) => ({
  id, sequence, kind: "control-flow" as const, actorId: "actor", touchpointId: "device", entry: { id: "entry", stateId: "from" },
  transition: { id, from: "from", to: "to" }
});

const operations = {
  a: [state("a-state", 0), transition("a-transition", 1), controlFlow("a-flow", 2), state("a-setup", 3, "urn:phase:setup"), state("a-routed", 4)],
  b: [state("b-state", 0), state("b-metrics", 1), state("b-missing", 2)],
  c: [state("c-state", 0)]
};
const execution = (key: keyof typeof operations, inputModeId: string) =>
  ({ runId: "run", executionId: `execution-${key}`, inputMode: { id: inputModeId }, plan: { id: `plan-${key}`, operations: operations[key] } });
const executions = { a: execution("a", "touch"), b: execution("b", "switch"), c: execution("c", "voice") };

type Session = Readonly<{ source(): Promise<string>; deviceMetrics(): Promise<object>; screenshot(): Promise<string> }>;
const session = (overrides: Partial<Session> = {}): Session => ({
  async source() { return hierarchy; },
  async deviceMetrics() { return metrics; },
  async screenshot() { return png; },
  ...overrides
});

const attempted = (operationId: string, operationKind: "state" | "transition" | "control-flow", outcome: RunResult["executions"][number]["outcome"], executor = "@openuji/journey-executor-appium/ios") =>
  ({ operationId, operationKind, executor: { name: executor }, outcome });
const passed = { kind: "passed" } as const;
const failed = { kind: "failed", error: { name: "Error", message: "device disconnected" } } as const;

const result: RunResult = {
  resourceDisposition: { kind: "released" }, ok: false, runId: "run", plan: { id: "plan-a" },
  assessments: [
    { kind: "applicable", inputMode: { id: "touch" } },
    { kind: "applicable", inputMode: { id: "switch" } },
    { kind: "applicable", inputMode: { id: "voice" } }
  ],
  executions: [
    { executionId: "execution-a", inputModeId: "touch", outcome: passed },
    { executionId: "execution-b", inputModeId: "switch", outcome: failed },
    { executionId: "execution-c", inputModeId: "voice", outcome: passed }
  ],
  evidence: {
    executions: [
      { executionId: "execution-a", inputModeId: "touch", operations: [
        attempted("a-state", "state", passed), attempted("a-transition", "transition", passed), attempted("a-flow", "control-flow", passed),
        attempted("a-setup", "state", passed), attempted("a-routed", "state", passed, "@openuji/journey-executor-playwright")
      ] },
      { executionId: "execution-b", inputModeId: "switch", operations: [
        attempted("b-state", "state", passed), attempted("b-metrics", "state", passed), attempted("b-missing", "state", failed)
      ] },
      { executionId: "execution-c", inputModeId: "voice", operations: [attempted("c-state", "state", passed)] }
    ]
  },
  errors: [failed.error]
};

export async function characterize(): Promise<unknown> {
  const writes: unknown[] = [];
  const observer = iosAccessibilityObserver({
    reportId: "ios-characterization",
    strict: true,
    screenshots: true,
    excludedPhaseIds: ["urn:phase:setup"],
    now: () => "2026-12-04T00:00:00.000Z",
    async writeArtifact({ name, data, contentType, scope }) {
      writes.push({ name, contentType, scope, data: typeof data === "string" ? data : { bytes: data.byteLength } });
      return { href: `files/${name}` };
    }
  });
  const observe = (observation: object) => observer.observeOperation!(observation as never);
  const [aState, aTransition, aFlow, aSetup] = operations.a;
  const [bState, bMetrics] = operations.b;
  observer.onExecutionStarted!({ execution: executions.a as never });
  await observe({ stage: "state-asserted", execution: executions.a, operation: aState, expectedMatchCount: 1, targets: [{ elementId: "e-1" }], session: session() });
  await observe({ stage: "transition-ready", execution: executions.a, operation: aTransition, expectedMatchCount: 1, targets: [{ elementId: "e-2" }], session: session() });
  await observe({ stage: "transition-completed", execution: executions.a, operation: aTransition });
  await observe({ stage: "control-flow-recorded", execution: executions.a, operation: aFlow });
  await observe({ stage: "state-asserted", execution: executions.a, operation: aSetup, expectedMatchCount: 1, targets: [], session: session() });
  observer.onExecutionStarted!({ execution: executions.b as never });
  await observe({ stage: "state-asserted", execution: executions.b, operation: bState, expectedMatchCount: 1, targets: [], session: session() });
  await observe({ stage: "state-asserted", execution: executions.b, operation: bMetrics, expectedMatchCount: 1, targets: [], session: session({ async deviceMetrics() { throw new Error("metrics unavailable"); } }) });
  observer.onExecutionStarted!({ execution: executions.c as never });
  // Stack traces depend on the caller, not on the observer; publication strips them anyway.
  return JSON.parse(JSON.stringify({ output: observer.output(result), writes }, (key, value: unknown) => key === "stack" ? undefined : value));
}
