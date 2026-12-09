import assert from "node:assert/strict";
import test from "node:test";
import {
  keyboardInputModalityId,
  keyboardTextEntryInputModalityId,
  nextStopMoveKindId,
  touchInputModalityId,
  type MaterializationOnlyTransitionPlanOperation,
  type ResolvedTransitionMaterialization
} from "@openuji/journey-execution-model";
import { withResourceScope, type JourneyPlan } from "@openuji/journey-runner";
import { playwrightDiscoveryExecutor, playwrightExecutor } from "../src/index.js";

const client = Object.freeze({ name: "client", resolveEntry: () => Object.freeze({ kind: "url" as const, url: "https://example.test/" }), resolveTransitionValue: () => undefined });
const vertex = { id: "state", type: "State" } as const;

const materialization = (id: string, modality: string): ResolvedTransitionMaterialization => ({
  id, transitionId: "urn:transition:next", modality: { id: modality },
  steps: [{ id: `${id}-step`, kind: "move", moveKind: { id: nextStopMoveKindId, type: "focus" } }]
});

/** A transition without a Command, declaring `materializations`. */
const withoutCommand = (...materializations: [ResolvedTransitionMaterialization, ...ResolvedTransitionMaterialization[]]): MaterializationOnlyTransitionPlanOperation => ({
  id: "next", sequence: 0, kind: "transition", actorId: "actor", touchpointId: "touchpoint",
  entry: { id: "entry", stateId: vertex.id }, entryBinding: { id: "entry-binding", value: "entry" },
  transition: { id: "urn:transition:next", from: vertex.id, to: vertex.id }, from: vertex, to: vertex, effects: [], materializations
});

const noneMessage = (modalities: string) =>
  new RegExp(`Transition urn:transition:next: Playwright performs none of its TransitionMaterializations without a Command activation \\(${modalities}\\)`);

test("a transition without a Command passes preflight when Playwright performs one of its materializations", () => {
  const executor = playwrightExecutor({ client });
  assert.doesNotThrow(() => executor.describeOperation!(withoutCommand(materialization("touch", touchInputModalityId), materialization("keyboard", keyboardInputModalityId))));
});

test("a transition without a Command fails preflight when Playwright performs none of its materializations", () => {
  const executor = playwrightExecutor({ client });
  assert.throws(() => executor.describeOperation!(withoutCommand(materialization("touch", touchInputModalityId))), noneMessage(touchInputModalityId));
  // Text entry types the transition's value at the Command's ObservationBinding, which such a transition has none of.
  assert.throws(() => executor.describeOperation!(withoutCommand(materialization("text", keyboardTextEntryInputModalityId))), noneMessage(keyboardTextEntryInputModalityId));
});

test("its performable materializations are still validated in preflight", () => {
  const unperformable: ResolvedTransitionMaterialization = { ...materialization("keyboard", keyboardInputModalityId), steps: [{ id: "bare", kind: "move" }] };
  assert.throws(() => playwrightExecutor({ client }).describeOperation!(withoutCommand(unperformable)), /step bare: a MoveStep without stepMoveKindRef cannot be performed/);
});

test("rediscovery rejects a transition without a Command, since it has no Command target to measure a path to", () => {
  const discovery = playwrightDiscoveryExecutor({ client }, { rediscover: true, record() {} });
  assert.throws(() => discovery.describeOperation!(withoutCommand(materialization("keyboard", keyboardInputModalityId))),
    /Transition urn:transition:next: rediscovery measures a path to the Command target, and a transition without Command activation has none/);
  assert.doesNotThrow(() => playwrightDiscoveryExecutor({ client }, { record() {} }).describeOperation!(withoutCommand(materialization("keyboard", keyboardInputModalityId))));
});

test("a transition without a Command is not performed without an input modality decision", async () => {
  const page = { async goto() {}, async close() {} };
  const browser = { async newContext() { return { async newPage() { return page; }, async close() {} }; } };
  const operation = withoutCommand(materialization("keyboard", keyboardInputModalityId));
  const settlement = await withResourceScope({}, async (resources) => {
    const execution = playwrightExecutor({ client, browser: browser as never }).createSession({
      resources, context: { runId: "run", executionId: "undecided", inputMode: { id: "inputMode" }, plan: { id: "plan", operations: [operation] } as JourneyPlan }
    });
    await execution.start();
    await assert.rejects(async () => execution.performTransition(operation), /Transition urn:transition:next requires an input modality decision/);
  });
  assert.equal(settlement.kind, "completed");
});
