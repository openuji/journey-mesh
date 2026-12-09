import assert from "node:assert/strict";
import test from "node:test";
import {
  keyboardInputModalityId,
  keyboardTextEntryInputModalityId,
  nextStopMoveKindId,
  touchInputModalityId,
  type ResolvedTransitionMaterialization,
  type TransitionPlanOperation
} from "@openuji/journey-execution-model";
import { withResourceScope, type JourneyPlan } from "@openuji/journey-runner";
import { playwrightDiscoveryExecutor, playwrightExecutor } from "../src/index.js";

const client = Object.freeze({ name: "client", resolveEntry: () => Object.freeze({ kind: "url" as const, url: "https://example.test/" }), resolveTransitionValue: () => undefined });
const vertex = { id: "state", type: "State" } as const;

const materialization = (id: string, modality: string): ResolvedTransitionMaterialization => ({
  id, transitionId: "urn:transition:next", modality: { id: modality },
  steps: [{ id: `${id}-step`, kind: "move", moveKind: { id: nextStopMoveKindId, type: "focus" } }]
});

/** A transition without declared `observation`, declaring `materializations`. */
const unobserved = (...materializations: [ResolvedTransitionMaterialization, ...ResolvedTransitionMaterialization[]]): TransitionPlanOperation => ({
  id: "next", sequence: 0, kind: "transition", actorId: "actor", touchpointId: "touchpoint",
  entry: { id: "entry", stateId: vertex.id }, entryBinding: { id: "entry-binding", value: "entry" },
  transition: { id: "urn:transition:next", from: vertex.id, to: vertex.id }, from: vertex, to: vertex, effects: [],
  interaction: { kind: "input", materializations }
});

const noneMessage = (modalities: string) =>
  new RegExp(`Transition urn:transition:next: Playwright performs none of its TransitionMaterializations without an observable target \\(${modalities}\\)`);

test("a transition without observation passes preflight when Playwright performs one of its materializations", () => {
  const executor = playwrightExecutor({ client });
  assert.doesNotThrow(() => executor.describeOperation!(unobserved(materialization("touch", touchInputModalityId), materialization("keyboard", keyboardInputModalityId))));
});

test("a transition without observation fails preflight when Playwright performs none of its materializations", () => {
  const executor = playwrightExecutor({ client });
  assert.throws(() => executor.describeOperation!(unobserved(materialization("touch", touchInputModalityId))), noneMessage(touchInputModalityId));
  // Text entry checks focus against declared observation bindings, which an unobserved transition lacks.
  assert.throws(() => executor.describeOperation!(unobserved(materialization("text", keyboardTextEntryInputModalityId))), noneMessage(keyboardTextEntryInputModalityId));
});

test("validateTransitionDecision enforces executor capability against the original operation", () => {
  const executor = playwrightExecutor({ client });
  const kb = materialization("keyboard", keyboardInputModalityId);
  const touch = materialization("touch", touchInputModalityId);
  const text = materialization("text", keyboardTextEntryInputModalityId);
  const operation = unobserved(touch, kb, text);
  assert.doesNotThrow(() => executor.validateTransitionDecision!(operation, { inputModeId: "kb", modality: kb.modality, materialization: kb }));
  assert.throws(() => executor.validateTransitionDecision!(operation, { inputModeId: "touch", modality: touch.modality, materialization: touch }), /Playwright executor does not support input modality urn:openuji:input:touch/);
  assert.throws(() => executor.validateTransitionDecision!(operation, { inputModeId: "text", modality: text.modality, materialization: text }), /text entry requires an observable target/);
});

test("its performable materializations are still validated in preflight", () => {
  const unperformable: ResolvedTransitionMaterialization = { ...materialization("keyboard", keyboardInputModalityId), steps: [{ id: "bare", kind: "move" }] };
  assert.throws(() => playwrightExecutor({ client }).describeOperation!(unobserved(unperformable)), /step bare: a MoveStep without stepMoveKindRef cannot be performed/);
});

test("rediscovery rejects an interactive transition without observation, while normal discovery accepts declared materializations", () => {
  const discovery = playwrightDiscoveryExecutor({ client }, { rediscover: true, record() {} });
  assert.throws(() => discovery.describeOperation!(unobserved(materialization("keyboard", keyboardInputModalityId))),
    /Transition urn:transition:next: rediscovery measures a path to an observable target, and this transition declares no observation/);
  assert.doesNotThrow(() => playwrightDiscoveryExecutor({ client }, { record() {} }).describeOperation!(unobserved(materialization("keyboard", keyboardInputModalityId))));
});

test("an interactive transition without observation is not performed without an input modality decision", async () => {
  const page = { async goto() {}, async close() {} };
  const browser = { async newContext() { return { async newPage() { return page; }, async close() {} }; } };
  const operation = unobserved(materialization("keyboard", keyboardInputModalityId));
  const settlement = await withResourceScope({}, async (resources) => {
    const execution = playwrightExecutor({ client, browser: browser as never }).createSession({
      resources, context: { runId: "run", executionId: "undecided", inputMode: { id: "inputMode" }, plan: { id: "plan", operations: [operation] } as JourneyPlan }
    });
    await execution.start();
    await assert.rejects(async () => execution.performTransition(operation), /Transition urn:transition:next requires an input modality decision/);
  });
  assert.equal(settlement.kind, "completed");
});
