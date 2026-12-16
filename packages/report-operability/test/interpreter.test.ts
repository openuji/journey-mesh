import assert from "node:assert/strict";
import test from "node:test";
import type { JourneyInputAction } from "@journey-mesh/core";
import type { JourneyPlanOperation } from "@journey-mesh/execution-model";
import { operabilityEvidenceFormat } from "@journey-mesh/observer-operability/evidence";
import { buildOperabilityReport, journeyMeshInterpreter, operabilityReportFormat } from "../src/index.js";

const keyboard = { id: "observability:keyboard" };
const pointer = { id: "observability:pointer" };
const textEntry = { id: "urn:openuji:input-modality:keyboard-text-entry" };
const tab = { id: "urn:locator:drafts-tab", role: "tab", accessibleName: "Drafts", features: [], contexts: [] };

const transition = (id: string, sequence: number, phaseId: string, materializations: unknown[] = []) => ({
  id, sequence, kind: "transition", segment: "pages", actorId: "owner", touchpointId: "web",
  entry: { id: "entry", stateId: "start" }, source: { references: { phaseId } },
  transition: { id: `urn:transition:${id}`, label: `Transition ${id}`, from: "a", to: "b" },
  interaction: materializations.length ? { kind: "input", requiredInputModalityProfiles: [], materializations } : { kind: "none" }
}) as unknown as JourneyPlanOperation;

const plan = {
  id: "plan",
  operations: [
    transition("login", 0, "urn:phase:setup"),
    { id: "drafts-state", sequence: 1, kind: "state" },
    transition("select-drafts", 2, "urn:phase:pages", [
      { id: "urn:material:keyboard", label: "Tab to the tab list, then arrow", transitionId: "urn:transition:select-drafts", modality: keyboard, steps: [
        { id: "urn:step:k1", kind: "move", moveKind: { id: "operability:nextStop", type: "focus" } },
        { id: "urn:step:k2", kind: "move", moveKind: { id: "operability:nextItem", type: "focus" }, locator: tab },
        { id: "urn:step:k3", kind: "activation" }
      ] },
      { id: "urn:material:pointer", transitionId: "urn:transition:select-drafts", modality: pointer, steps: [
        { id: "urn:step:p1", kind: "move", moveKind: { id: "operability:pointAt", type: "move" }, locator: tab },
        { id: "urn:step:p2", kind: "activation" }
      ] }
    ]),
    transition("enter-title", 3, "urn:phase:pages")
  ]
} as never;

const action = (executionId: string, operationId: string, id: string, status: JourneyInputAction["status"], extra: Partial<JourneyInputAction>): JourneyInputAction => ({
  id, runId: "run", executionId, inputModeId: executionId, operationId, modalityId: "m", command: "move", unit: "adapter-command", status, ...extra
});

const result = {
  resourceDisposition: { kind: "released" },
  runId: "run", plan: { id: "plan" }, ok: false, assessments: [], errors: [],
  executions: [{ executionId: "keyboard-only", inputModeId: "keyboard-only" }, { executionId: "default", inputModeId: "default" }],
  evidence: { executions: [
    { executionId: "keyboard-only", inputModeId: "keyboard-only", operations: [
      { operationId: "login", operationKind: "transition", outcome: { kind: "passed" } },
      { operationId: "select-drafts", operationKind: "transition", outcome: { kind: "failed", error: { name: "Error", message: "focus did not move" } } }
    ] },
    { executionId: "default", inputModeId: "default", operations: [
      { operationId: "select-drafts", operationKind: "transition", outcome: { kind: "passed" } },
      { operationId: "enter-title", operationKind: "transition", outcome: { kind: "passed" } }
    ] }
  ] }
} as never;

const evidence = {
  format: operabilityEvidenceFormat as typeof operabilityEvidenceFormat, version: 1 as const,
  decisions: [
    { runId: "run", executionId: "keyboard-only", inputModeId: "keyboard-only", operationId: "select-drafts", inputModalityProfileId: "urn:p:keyboard", modalityId: keyboard.id, materializationId: "urn:material:keyboard" },
    { runId: "run", executionId: "default", inputModeId: "default", operationId: "select-drafts", inputModalityProfileId: "urn:p:pointer", modalityId: pointer.id, materializationId: "urn:material:pointer" },
    { runId: "run", executionId: "default", inputModeId: "default", operationId: "enter-title", inputModalityProfileId: "urn:p:text", modalityId: textEntry.id }
  ],
  actions: [
    action("keyboard-only", "select-drafts", "k/0", "completed", { stepId: "urn:step:k1", gesture: "Tab" }),
    action("keyboard-only", "select-drafts", "k/1", "failed", { stepId: "urn:step:k2", gesture: "ArrowRight", error: { name: "Error", message: "focus did not move" } }),
    action("default", "select-drafts", "d/0", "completed", { stepId: "urn:step:p1", gesture: "pointer-move" }),
    action("default", "select-drafts", "d/1", "completed", { stepId: "urn:step:p2", gesture: "pointer-press", command: "activate" }),
    action("default", "enter-title", "d/2", "completed", { command: "text-entry", gesture: "type" })
  ]
};

test("each transition shows its declared steps with the key used and the outcome, per input mode", () => {
  const report = buildOperabilityReport({ observerId: "input-steps", test: { plan, result }, evidence, excludedPhaseIds: ["urn:phase:setup"] });
  assert.equal(report.format, operabilityReportFormat);
  const [keyboardRun, defaultRun] = report.executions;
  assert.deepEqual(keyboardRun!.transitions.map((item) => item.operationId), ["select-drafts", "enter-title"], "setup phases are left out");
  const selected = keyboardRun!.transitions[0]!;
  assert.equal(selected.outcome, "failed");
  assert.equal(selected.error, "focus did not move");
  assert.deepEqual(selected.input, { modalityId: keyboard.id, inputModalityProfileId: "urn:p:keyboard", materialization: { id: "urn:material:keyboard", label: "Tab to the tab list, then arrow" } });
  assert.deepEqual(selected.steps.map((step) => [step.position, step.kind, step.moveKindId, step.gesture, step.status]), [
    [1, "move", "operability:nextStop", "Tab", "completed"],
    [2, "move", "operability:nextItem", "ArrowRight", "failed"],
    [3, "activation", undefined, undefined, "not-performed"]
  ]);
  assert.deepEqual(selected.steps[1]!.locator, { id: "urn:locator:drafts-tab", role: "tab", name: "Drafts" });
  assert.equal(selected.steps[1]!.error, "focus did not move");
  assert.equal(keyboardRun!.transitions[1]!.outcome, "not-executed");
  assert.equal(keyboardRun!.transitions[1]!.input, undefined);

  assert.deepEqual(defaultRun!.transitions[0]!.steps.map((step) => step.gesture), ["pointer-move", "pointer-press"]);
  const typed = defaultRun!.transitions[1]!;
  assert.equal(typed.input?.materialization, undefined);
  assert.deepEqual(typed.steps.map((step) => [step.kind, step.gesture, step.status]), [["text-entry", "type", "completed"]]);
  assert.deepEqual(report.summary, { transitions: 4, materialized: 2, steps: 6, failedSteps: 1 });
  assert.ok(Object.isFrozen(report.executions));
});

test("the interpreter publishes one labelled data document and no node metrics", async () => {
  const output = { id: "input-steps", kind: "operability", measurements: [], evidence, errors: [] };
  const interpretation = await journeyMeshInterpreter.interpret({ test: { plan, result } as never, output, excludedPhaseIds: [], read: async () => new Uint8Array(), readJson: async () => ({}) as never }, undefined);
  assert.equal(interpretation.nodes, undefined);
  assert.deepEqual(interpretation.data?.map((item) => [item.name, item.format, item.label]), [["operability.json", operabilityReportFormat, "Input steps"]]);
  await assert.rejects(async () => journeyMeshInterpreter.interpret({ test: { plan, result } as never, output: { ...output, evidence: {} }, excludedPhaseIds: [], read: async () => new Uint8Array(), readJson: async () => ({}) as never }, undefined), /has no recorded operability evidence/);
});

test("executor-scoped operationIds omit transitions of other executors and preserve touch move IRIs", () => {
  const touch = { id: "urn:openuji:input:touch", label: "Touch" };
  const row = { id: "urn:locator:ios-files-first-row", role: "text", accessibleName: "Documents", features: [], contexts: [] };
  const refresh = transition("bob-refreshes-files", 4, "urn:phase:pages", [{
    id: "urn:materialization:bob-refreshes-files:touch",
    label: "Swipe down on the Files list to refresh",
    transitionId: "urn:transition:bob-refreshes-files",
    modality: touch,
    steps: [{ id: "urn:step:refresh:1", kind: "move", moveKind: { id: "urn:openuji:move:swipe-down", type: "move" }, locator: row }]
  }]);
  const mixedPlan = { id: "plan", operations: [...(plan as { operations: JourneyPlanOperation[] }).operations, refresh] } as never;
  const mixedResult = {
    resourceDisposition: { kind: "released" },
    runId: "run",
    executions: [{ executionId: "touch-01", inputModeId: "default-web-touch-ios" }],
    evidence: {
      executions: [{
        executionId: "touch-01",
        inputModeId: "default-web-touch-ios",
        operations: [
          { operationId: "select-drafts", operationKind: "transition", outcome: { kind: "passed" } },
          { operationId: "bob-refreshes-files", operationKind: "transition", outcome: { kind: "passed" } }
        ]
      }]
    }
  } as never;
  const iosEvidence = {
    format: operabilityEvidenceFormat as typeof operabilityEvidenceFormat,
    version: 1 as const,
    operationIds: ["bob-refreshes-files"],
    decisions: [{
      runId: "run",
      executionId: "touch-01",
      inputModeId: "default-web-touch-ios",
      operationId: "bob-refreshes-files",
      inputModalityProfileId: "urn:input-modality-profile:touch",
      modalityId: touch.id,
      modalityLabel: "Touch",
      materializationId: "urn:materialization:bob-refreshes-files:touch"
    }],
    actions: [
      action("touch-01", "bob-refreshes-files", "i/0", "completed", {
        modalityId: touch.id,
        materializationId: "urn:materialization:bob-refreshes-files:touch",
        stepId: "urn:step:refresh:1",
        gesture: "swipe-down"
      })
    ]
  };
  const report = buildOperabilityReport({ observerId: "ios-input-steps", test: { plan: mixedPlan, result: mixedResult }, evidence: iosEvidence, excludedPhaseIds: ["urn:phase:setup"] });
  assert.deepEqual(report.executions[0]!.transitions.map((item) => item.operationId), ["bob-refreshes-files"]);
  assert.deepEqual(report.executions[0]!.transitions[0]!.steps, [{
    position: 1,
    stepId: "urn:step:refresh:1",
    kind: "move",
    moveKindId: "urn:openuji:move:swipe-down",
    locator: { id: "urn:locator:ios-files-first-row", role: "text", name: "Documents" },
    gesture: "swipe-down",
    status: "completed"
  }]);
  assert.deepEqual(report.summary, { transitions: 1, materialized: 1, steps: 1, failedSteps: 0 });
});

test("a version 2 decision without an InputModalityProfile shows the materialization it ran", () => {
  const arrow = { id: "urn:material:arrow", label: "Arrow to the next tab", transitionId: "urn:transition:next-tab", modality: keyboard,
    steps: [{ id: "urn:step:a1", kind: "move", moveKind: { id: "operability:nextItem", type: "focus" }, locator: tab }] };
  const nextTab = {
    id: "next-tab", sequence: 0, kind: "transition", segment: "pages", actorId: "owner", touchpointId: "web", entry: { id: "entry", stateId: "start" },
    transition: { id: "urn:transition:next-tab", from: "a", to: "b" }, from: { id: "a", type: "State" }, to: { id: "b", type: "State" }, effects: [],
    interaction: { kind: "input", requiredInputModalityProfiles: [], materializations: [arrow] }
  } as unknown as JourneyPlanOperation;
  const run = {
    resourceDisposition: { kind: "released" }, runId: "run", plan: { id: "plan" }, ok: true, assessments: [], errors: [],
    executions: [{ executionId: "keyboard-only", inputModeId: "keyboard-only" }],
    evidence: { executions: [{ executionId: "keyboard-only", inputModeId: "keyboard-only", operations: [{ operationId: "next-tab", operationKind: "transition", outcome: { kind: "passed" } }] }] }
  } as never;
  // The record the observer writes for such a decision (journey-observer-operability's observer test).
  const recorded = {
    format: operabilityEvidenceFormat as typeof operabilityEvidenceFormat, version: 2 as const,
    decisions: [{ runId: "run", executionId: "keyboard-only", inputModeId: "keyboard-only", operationId: "next-tab", modalityId: keyboard.id, materializationId: arrow.id }],
    actions: [action("keyboard-only", "next-tab", "k/0", "completed", { stepId: "urn:step:a1", gesture: "ArrowRight" })]
  };
  const report = buildOperabilityReport({ observerId: "input-steps", test: { plan: { id: "plan", operations: [nextTab] } as never, result: run }, evidence: recorded, excludedPhaseIds: [] });
  const [crossed] = report.executions[0]!.transitions;
  assert.equal(crossed!.label, "urn:transition:next-tab");
  assert.equal(crossed!.outcome, "passed");
  assert.deepEqual(crossed!.input, { modalityId: keyboard.id, materialization: { id: arrow.id, label: arrow.label } });
  assert.deepEqual(crossed!.steps.map((step) => [step.kind, step.moveKindId, step.gesture, step.status]), [["move", "operability:nextItem", "ArrowRight", "completed"]]);
});

test("a fallback is shown next to the failed way, never in its place", () => {
  const [byKeyboard, byPointer] = ((plan as { operations: { interaction: { materializations: { id: string }[] } }[] }).operations[2]!).interaction.materializations;
  const menu = { ...transition("open-menu", 0, "urn:phase:pages"), interaction: { kind: "input", requiredInputModalityProfiles: [], materializations: [byKeyboard], fallbacks: [byPointer] } };
  const run = (continuation: object) => ({
    resourceDisposition: { kind: "released" }, runId: "run", executions: [{ executionId: "e", inputModeId: "keyboard-only" }],
    evidence: { executions: [{ executionId: "e", inputModeId: "keyboard-only", operations: [
      { operationId: "open-menu", operationKind: "transition", outcome: { kind: "failed", error: { name: "Error", message: "focus did not move" } }, ...continuation }
    ] }] }
  }) as never;
  const decision = (modalityId: string, materializationId: string) => ({ runId: "run", executionId: "e", inputModeId: "keyboard-only", operationId: "open-menu", modalityId, materializationId });
  const recorded = {
    format: operabilityEvidenceFormat as typeof operabilityEvidenceFormat, version: 2 as const,
    decisions: [decision(keyboard.id, "urn:material:keyboard"), decision(pointer.id, "urn:material:pointer")],
    actions: [
      action("e", "open-menu", "0", "failed", { materializationId: "urn:material:keyboard", stepId: "urn:step:k1", gesture: "Tab" }),
      action("e", "open-menu", "1", "completed", { materializationId: "urn:material:pointer", stepId: "urn:step:p1", gesture: "pointer-move" }),
      action("e", "open-menu", "2", "completed", { materializationId: "urn:material:pointer", stepId: "urn:step:p2", gesture: "pointer-press", command: "activate" })
    ]
  };
  const build = (continuation: object, evidence = recorded) =>
    buildOperabilityReport({ observerId: "steps", test: { plan: { id: "plan", operations: [menu] } as never, result: run(continuation) }, evidence, excludedPhaseIds: [] });
  const report = build({ continuedWith: "urn:material:pointer" });
  const [shown] = report.executions[0]!.transitions;
  assert.equal(shown!.outcome, "failed");
  assert.equal(shown!.input?.materialization?.id, "urn:material:keyboard");
  assert.deepEqual(shown!.steps.map(({ status }) => status), ["failed", "not-performed", "not-performed"]);
  assert.equal(shown!.continuedWith, "urn:material:pointer");
  assert.deepEqual(shown!.fallbacks?.map(({ input, steps }) => [input.materialization?.id, steps.map(({ gesture, status }) => [gesture, status])]), [
    ["urn:material:pointer", [["pointer-move", "completed"], ["pointer-press", "completed"]]]
  ]);
  assert.deepEqual([report.summary.materialized, report.summary.failedSteps], [1, 1], "the summary counts the selected way");
  const stopped = build({ notContinued: "the application may have changed" }, { ...recorded, decisions: recorded.decisions.slice(0, 1), actions: recorded.actions.slice(0, 1) });
  assert.equal(stopped.executions[0]!.transitions[0]!.fallbacks, undefined);
  assert.equal(stopped.executions[0]!.transitions[0]!.notContinued, "the application may have changed");
});
