import assert from "node:assert/strict";
import test from "node:test";
import { executionDescriptor, type JourneyPlan, type RunResult, type TransitionPlanOperation } from "@openuji/journey-runner";
import { axeObserver } from "../src/index.js";
import { buildAxeAuditReport } from "../src/audit/audit-report.js";
import type { AxeResults } from "../src/types.js";

const keyboard = { id: "observability:keyboard" };
const state = (index: number) => ({
  id: `state-${index}`, sequence: index * 2, kind: "state" as const, actorId: "actor", touchpointId: "app",
  entry: { id: "entry", stateId: "state-0" }, state: { id: `state-${index}` }, surface: { id: "surface" },
  target: { expectedMatchCount: 1, bindings: [], observation: { stateId: `state-${index}`, surfaceId: "surface", expectedMatchCount: 1, bindings: [] } }
});
/** A transition without declared `observation`, between `from` and `to`. */
const crossing = (id: string, sequence: number, from: number, to: number): TransitionPlanOperation => ({
  id, sequence, kind: "transition", actorId: "actor", touchpointId: "app", entry: { id: "entry", stateId: "state-0" },
  transition: { id, from: `state-${from}`, to: `state-${to}` }, from: { id: `state-${from}`, type: "State" }, to: { id: `state-${to}`, type: "State" }, effects: [],
  interaction: {
    kind: "input",
    requiredInputModalityProfiles: [],
    materializations: [{ id: `${id}-keyboard`, transitionId: id, modality: keyboard, steps: [{ id: `${id}-next`, kind: "move", moveKind: { id: "operability:nextItem", type: "focus" } }] }]
  }
});
const [before, after] = [state(0), state(1)];
const cross = crossing("cross", 1, 0, 1);
const crossBack = crossing("cross-back", 3, 1, 0);
const plan: JourneyPlan = { id: "adjacent-plan", operations: [before, cross, after, crossBack] };
const emptyScan = (): AxeResults => ({ url: "https://example.test/", violations: [], incomplete: [], inapplicable: [], passes: [] }) as unknown as AxeResults;

/** Observe the walk up to `after`; `cross-back` is never reached. `states` limits which States are asserted. */
async function observeWalk(states: readonly (typeof before)[] = [before, after]) {
  const audited: string[] = [];
  const observer = axeObserver({
    reportId: "coverage",
    artifacts: { files: [], async write(input) { return { name: input.name, href: `files/${input.name}`, contentType: input.contentType }; }, async read() { throw new Error("unused"); } },
    async auditRunner(input) {
      audited.push(input.auditId);
      return buildAxeAuditReport({ auditId: input.auditId, metadata: input.metadata, url: "https://example.test/", createdAt: "now", strict: false }, [], { pageState: emptyScan(), matchedSurface: emptyScan() });
    }
  });
  const execution = executionDescriptor({ plan, inputMode: { id: "keyboard" }, runId: "run", executionId: "keyboard-01" });
  observer.onExecutionStarted!({ execution });
  const assertState = (operation: typeof before) => observer.observeOperation!({ stage: "state-asserted", execution, operation, expectedMatchCount: 1, locator: {} as never, page: {} as never });
  if (states.includes(before)) await assertState(before);
  const decision = { inputModeId: "keyboard", modality: keyboard, materialization: cross.interaction.kind === "input" ? cross.interaction.materializations[0]! : undefined! };
  await observer.observeOperation!({ stage: "transition-ready", execution, operation: cross, page: {} as never, decision });
  if (states.includes(after)) await assertState(after);
  const result = (outcome: "passed" | "failed"): RunResult => ({
    resourceDisposition: { kind: "released" }, ok: outcome === "passed", runId: "run", plan: { id: plan.id }, errors: [],
    assessments: [{ kind: "applicable", inputMode: { id: "keyboard" } }],
    executions: [{ executionId: "keyboard-01", inputModeId: "keyboard", outcome: outcome === "passed" ? { kind: "passed" } : { kind: "failed", error: { name: "Error", message: "stopped" } } }],
    evidence: { executions: [{ executionId: "keyboard-01", inputModeId: "keyboard", operations: [before, cross, after].map((op) => ({ operationId: op.id, operationKind: op.kind, outcome: { kind: "passed" } })) }] }
  });
  return { observer, audited, result };
}

test("a transition without a Command is recorded as having no Command Surface to audit, and its destination State is still audited", async () => {
  const { observer, audited } = await observeWalk();
  assert.deepEqual(audited, ["keyboard-000-state-0", "keyboard-002-state-1"]);
  const crossed = observer.evidence.find((fact) => fact.kind === "operation-observed" && fact.evidence.operation.id === "cross");
  assert.ok(crossed?.kind === "operation-observed" && "notApplicable" in crossed.evidence);
  assert.deepEqual(crossed.evidence.notApplicable, { reason: "Transition cross declares no observable Surface to audit." });
});

test("transitions without a Command are never expected audits, reached or not; execution and scan coverage still decide the status", async () => {
  const walked = await observeWalk();
  assert.ok(walked.observer.output(walked.result("passed")).measurements.every((metric) => metric.status === "available"),
    "neither the reached nor the unreached transition without a Command counts as a missing audit");
  assert.ok(walked.observer.output(walked.result("failed")).measurements.every((metric) => metric.status === "partial"),
    "a failed execution stays partial");
  const unscanned = await observeWalk([]);
  assert.ok(unscanned.observer.output(unscanned.result("passed")).measurements.every((metric) => metric.status === "unavailable" && metric.reason === "No completed axe scans."),
    "no completed scans stays unavailable, though no audit was expected");
});
