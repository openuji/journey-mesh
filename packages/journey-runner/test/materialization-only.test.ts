import assert from "node:assert/strict";
import test from "node:test";
import {
  planTransitionProblem,
  runJourney,
  type JourneyExecutor,
  type JourneyPlan,
  type JourneyPlanOperation,
  type MaterializationOnlyTransitionPlanOperation,
  type ActivationBackedTransitionPlanOperation
} from "../src/index.js";

// A transition performed without Command activation: no Surface, activation event, binding or InputModalityProfile.
const vertex = Object.freeze({ id: "urn:test:a", type: "State" as const });
const target = Object.freeze({ id: "urn:test:b", type: "State" as const });
const base = Object.freeze({
  actorId: "urn:test:actor",
  touchpointId: "urn:test:touchpoint",
  entry: Object.freeze({ id: "urn:test:entry", stateId: vertex.id })
});
const keyboard = Object.freeze({ id: "urn:test:keyboard" });
const pointer = Object.freeze({ id: "urn:test:pointer" });
const byKeyboard = Object.freeze({
  id: "urn:test:by-keyboard", transitionId: "urn:test:move", modality: keyboard,
  steps: Object.freeze([Object.freeze({ id: "urn:test:next", kind: "move" as const })])
});
const byPointer = Object.freeze({
  id: "urn:test:by-pointer", transitionId: "urn:test:move", modality: pointer,
  steps: Object.freeze([Object.freeze({ id: "urn:test:click", kind: "activation" as const })])
});
const move: MaterializationOnlyTransitionPlanOperation = {
  ...base, id: "move", sequence: 0, kind: "transition",
  transition: { id: "urn:test:move", from: vertex.id, to: target.id },
  from: vertex, to: target, effects: [], materializations: [byKeyboard, byPointer]
};
const profile = Object.freeze({ id: "urn:test:profile", modalities: Object.freeze([keyboard]) });
const activated: ActivationBackedTransitionPlanOperation = {
  ...base, id: "activated", sequence: 0, kind: "transition",
  transition: { id: "urn:test:command", from: vertex.id, to: target.id },
  from: vertex, to: target, effects: [], surface: { id: "urn:test:surface" },
  activation: {
    transitionId: "urn:test:command", eventId: "urn:test:event", from: vertex, to: target, surfaceId: "urn:test:surface",
    requiredInputModalityProfiles: [profile], bindings: []
  }
};

const plan = (...operations: JourneyPlanOperation[]): JourneyPlan => Object.freeze({ id: "urn:test:plan", operations: Object.freeze(operations) });

/** Records what the executor is asked to describe and perform; `performs` says which materializations it can perform. */
function recordingExecutor(performs: readonly string[] = [byKeyboard.id, byPointer.id]) {
  const performed: unknown[] = [];
  const described: JourneyPlanOperation[] = [];
  let sessions = 0;
  const executor: JourneyExecutor = {
    name: "recording",
    describeOperation(operation) {
      described.push(operation);
      if (operation.kind === "transition" && !operation.activation && !operation.materializations.some((item) => performs.includes(item.id))) {
        throw new Error(`recording performs none of ${operation.materializations.map((item) => item.id).join(", ")}`);
      }
      return { name: "recording" };
    },
    createSession: () => {
      sessions++;
      return { start() {}, openEntry() {}, assertState() {}, recordControlFlow() {}, close() {}, performTransition(_operation, decision) { performed.push(decision); } };
    }
  };
  return { executor, performed, described, sessions: () => sessions };
}

test("a transition is activation-backed or materialization-only; every other shape is a plan problem", () => {
  const malformed: [string, unknown, RegExp][] = [
    ["null activation", { ...activated, activation: null }, /null Surface or activation/],
    ["null surface", { ...activated, surface: null }, /null Surface or activation/],
    ["activation without Surface", { ...activated, surface: undefined }, /an activation without a Surface/],
    ["Surface without activation", { ...move, surface: { id: "urn:test:surface" } }, /a Surface without an activation/],
    ["Surface that is not an object", { ...activated, surface: "urn:test:surface" }, /Surface that is not an object/],
    ["activation without profiles", { ...activated, activation: { ...activated.activation, requiredInputModalityProfiles: undefined } }, /without a list of required InputModalityProfiles/],
    ["no materializations", { ...move, materializations: undefined }, /neither a Command activation nor a declared materialization/],
    ["empty materializations", { ...move, materializations: [] }, /neither a Command activation nor a declared materialization/],
    ["materializations that are not a list", { ...activated, materializations: { 0: byKeyboard } }, /materializations that are not a list/],
    ["null materialization", { ...move, materializations: [byKeyboard, null] }, /materializations\[1\] is not a TransitionMaterialization/],
    ["materialization without id", { ...move, materializations: [{ ...byKeyboard, id: "" }] }, /materializations\[0\] is not a TransitionMaterialization/],
    ["materialization without modality", { ...move, materializations: [{ ...byKeyboard, modality: null }] }, /materializations\[0\] is not a TransitionMaterialization/],
    ["materialization without steps", { ...move, materializations: [{ ...byKeyboard, steps: undefined }] }, /materializations\[0\] is not a TransitionMaterialization/],
    ["repeated materialization", { ...move, materializations: [byKeyboard, byKeyboard] }, /declares TransitionMaterialization urn:test:by-keyboard twice/]
  ];
  for (const [name, operation, problem] of malformed) {
    assert.match(planTransitionProblem(plan(operation as JourneyPlanOperation)) ?? "", problem, name);
  }
  assert.equal(planTransitionProblem(plan(move)), undefined);
  assert.equal(planTransitionProblem(plan(activated)), undefined);
  assert.equal(planTransitionProblem(plan({ ...activated, materializations: [] })), undefined, "an activation-backed transition may declare no materialization");
});

test("a malformed transition never starts: no executor session is created", async () => {
  const recording = recordingExecutor();
  await assert.rejects(
    runJourney({ plan: plan({ ...move, materializations: [] } as unknown as JourneyPlanOperation), inputModes: [{ id: "mode" }], executor: recording.executor }),
    /Transition operation move has neither a Command activation nor a declared materialization/
  );
  assert.equal(recording.sessions(), 0);
});

test("a transition without Command activation is performed only through the declared materialization the selector chose", async () => {
  const recording = recordingExecutor();
  let asked = 0;
  const result = await runJourney({
    plan: plan(move),
    inputModes: [{ id: "mode", selectInputModality: () => { asked++; return { inputModeId: "mode", modality: pointer, materialization: byPointer }; } }],
    executor: recording.executor
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(asked, 1, "no InputModalityProfile is required, yet the selector is always asked");
  assert.deepEqual(recording.performed, [{ inputModeId: "mode", modality: pointer, materialization: byPointer }]);
  assert.equal(Object.hasOwn(recording.performed[0] as object, "inputModalityProfile"), false);
});

test("a selection that is not a declared materialization of a transition without Command activation is rejected before input", async () => {
  const selections: [string, unknown, RegExp][] = [
    ["no selection", null, /returned no valid input modality decision/],
    ["a profile", { modality: keyboard, materialization: byKeyboard, inputModalityProfile: profile }, /chose an InputModalityProfile, but a transition without Command activation requires none/],
    ["a null profile", { modality: keyboard, materialization: byKeyboard, inputModalityProfile: null }, /chose an InputModalityProfile/],
    ["no materialization", { modality: keyboard }, /needs a declared TransitionMaterialization/],
    ["an undeclared materialization", { modality: keyboard, materialization: { ...byKeyboard, id: "urn:test:invented" } }, /TransitionMaterialization urn:test:invented, which the transition does not declare/],
    ["a modality mismatch", { modality: pointer, materialization: byKeyboard }, /urn:test:by-keyboard is performed through urn:test:keyboard, not the selected urn:test:pointer/]
  ];
  for (const [name, selected, problem] of selections) {
    const recording = recordingExecutor();
    const result = await runJourney({ plan: plan(move), inputModes: [{ id: "mode", selectInputModality: () => selected as never }], executor: recording.executor });
    assert.equal(result.ok, false, name);
    assert.match(result.errors[0]!.message, problem, name);
    assert.deepEqual(recording.performed, [], name);
  }
});

test("a selector cannot change a declared materialization's steps or modality: the executor gets the declaration", async () => {
  const recording = recordingExecutor();
  const altered = { ...byKeyboard, steps: [{ id: "urn:test:injected", kind: "shortcut" as const }], modality: { ...keyboard, label: "Injected" } };
  const result = await runJourney({
    plan: plan(move),
    inputModes: [{ id: "mode", selectInputModality: () => ({ inputModeId: "other", modality: { ...keyboard, label: "Injected" }, materialization: altered }) }],
    executor: recording.executor
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const [decision] = recording.performed as { materialization: unknown; modality: unknown; inputModeId: string }[];
  assert.equal(decision!.materialization, move.materializations[0], "the plan's own object, not the selector's copy");
  assert.equal(decision!.modality, byKeyboard.modality);
  assert.equal(decision!.inputModeId, "mode");
});

test("before input is sent, the executor validates the transition as selected and refuses a materialization it cannot perform", async () => {
  const recording = recordingExecutor([byKeyboard.id]);
  const result = await runJourney({
    plan: plan(move),
    inputModes: [{ id: "mode", selectInputModality: () => ({ inputModeId: "mode", modality: pointer, materialization: byPointer }) }],
    executor: recording.executor
  });
  assert.equal(result.ok, false);
  assert.match(result.errors[0]!.message, /recording performs none of urn:test:by-pointer/);
  assert.deepEqual(recording.performed, [], "a runtime decision cannot bypass the executor's capability");
  const asSelected = recording.described.filter((operation) => operation.kind === "transition" && operation.materializations?.length === 1);
  assert.deepEqual(asSelected.map((operation) => operation.kind === "transition" && operation.materializations!.map((item) => item.id)), [[byPointer.id]]);
});

test("an effect of a transition without Command activation is verified, and fails preflight without a verifier", async () => {
  const effect = { id: "urn:test:effect", producedRefs: [], consumedRefs: [], produced: [], consumed: [] };
  const withEffect: MaterializationOnlyTransitionPlanOperation = { ...move, effects: [effect] };
  const inputModes = [{ id: "mode", selectInputModality: () => ({ inputModeId: "mode", modality: keyboard, materialization: byKeyboard }) }];
  await assert.rejects(runJourney({ plan: plan(withEffect), inputModes, executor: recordingExecutor().executor }), /declares effects urn:test:effect but no environment verifies them/);
  const verified: unknown[] = [];
  const result = await runJourney({
    plan: plan(withEffect), inputModes, executor: recordingExecutor().executor,
    environment: { verifyEffect: ({ effect, decision }) => { verified.push([effect.id, decision?.materialization?.id]); } }
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(verified, [["urn:test:effect", byKeyboard.id]]);
});
