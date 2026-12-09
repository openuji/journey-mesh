import assert from "node:assert/strict";
import test from "node:test";
import {
  planTransitionProblem,
  routedExecutor,
  runJourney,
  type InputModalityDecision,
  type JourneyExecutor,
  type JourneyPlan,
  type JourneyPlanOperation,
  type TransitionPlanOperation
} from "../src/index.js";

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
const inputModalityProfile = Object.freeze({ id: "urn:test:profile", modalities: Object.freeze([keyboard]) });
const observation = Object.freeze({ surface: Object.freeze({ id: "urn:test:surface" }), event: Object.freeze({ id: "urn:test:event" }), bindings: Object.freeze([]) });

/** Orthogonal transition shapes using the single TransitionPlanOperation contract. */
const materializedUnobserved: TransitionPlanOperation = {
  ...base, id: "move", sequence: 0, kind: "transition",
  transition: { id: "urn:test:move", from: vertex.id, to: target.id },
  from: vertex, to: target, effects: [],
  interaction: { kind: "input", requiredInputModalityProfiles: [], materializations: [byKeyboard, byPointer] }
};
const constrainedObserved: TransitionPlanOperation = {
  ...base, id: "constrained", sequence: 0, kind: "transition",
  transition: { id: "urn:test:command", from: vertex.id, to: target.id },
  from: vertex, to: target, effects: [],
  interaction: { kind: "input", requiredInputModalityProfiles: [inputModalityProfile], materializations: [] },
  observation
};
const materializedObserved: TransitionPlanOperation = {
  ...constrainedObserved, id: "materialized-observed",
  interaction: { kind: "input", requiredInputModalityProfiles: [], materializations: [byKeyboard] }
};
const noInputObserved: TransitionPlanOperation = {
  ...constrainedObserved, id: "no-input-observed",
  interaction: { kind: "none" }
};
const noInputUnobserved: TransitionPlanOperation = {
  ...materializedUnobserved, id: "no-input-unobserved",
  interaction: { kind: "none" }
};

const plan = (...operations: JourneyPlanOperation[]): JourneyPlan => Object.freeze({ id: "urn:test:plan", operations: Object.freeze(operations) });

/** Records validated operations/decisions and performed decisions; `performs` lists allowed materialization IDs. */
function recordingExecutor(performs: readonly string[] = [byKeyboard.id, byPointer.id]) {
  const performed: unknown[] = [];
  const validated: Array<{ operation: TransitionPlanOperation; decision: InputModalityDecision }> = [];
  let sessions = 0;
  const executor: JourneyExecutor = {
    name: "recording",
    validateTransitionDecision(operation, decision) {
      validated.push({ operation, decision });
      if (decision.materialization && !performs.includes(decision.materialization.id)) {
        throw new Error(`recording does not perform ${decision.materialization.id}`);
      }
    },
    createSession: () => {
      sessions++;
      return { start() {}, openEntry() {}, assertState() {}, recordControlFlow() {}, close() {}, performTransition(_operation, decision) { performed.push(decision); } };
    }
  };
  return { executor, performed, validated, sessions: () => sessions };
}

test("planTransitionProblem accepts all five orthogonal transition shapes and rejects every malformed shape", () => {
  for (const valid of [materializedUnobserved, constrainedObserved, materializedObserved, noInputObserved, noInputUnobserved]) {
    assert.equal(planTransitionProblem(plan(valid)), undefined, valid.id);
  }
  const malformed: [string, unknown, RegExp][] = [
    ["missing interaction", { ...materializedUnobserved, interaction: undefined }, /must declare an interaction object/],
    ["null interaction", { ...materializedUnobserved, interaction: null }, /must declare an interaction object/],
    ["unknown interaction kind", { ...materializedUnobserved, interaction: { kind: "auto" } }, /unsupported interaction kind auto/],
    ["none with materializations", { ...noInputUnobserved, interaction: { kind: "none", materializations: [] } }, /must not declare requiredInputModalityProfiles or materializations/],
    ["none with profiles", { ...noInputUnobserved, interaction: { kind: "none", requiredInputModalityProfiles: [inputModalityProfile] } }, /must not declare requiredInputModalityProfiles or materializations/],
    ["missing requiredInputModalityProfiles array", { ...constrainedObserved, interaction: { kind: "input", materializations: [byKeyboard] } }, /requiredInputModalityProfiles that are not a list/],
    ["invalid profile entry", { ...constrainedObserved, interaction: { kind: "input", requiredInputModalityProfiles: [{ id: "p", modalities: [] }], materializations: [] } }, /requiredInputModalityProfiles\[0\] is not an InputModalityProfile/],
    ["missing materializations array", { ...constrainedObserved, interaction: { kind: "input", requiredInputModalityProfiles: [inputModalityProfile] } }, /materializations that are not a list/],
    ["neither profiles nor materializations", { ...materializedUnobserved, interaction: { kind: "input", requiredInputModalityProfiles: [], materializations: [] } }, /neither required InputModalityProfiles nor a TransitionMaterialization/],
    ["materializations not a list", { ...constrainedObserved, interaction: { kind: "input", requiredInputModalityProfiles: [inputModalityProfile], materializations: { 0: byKeyboard } } }, /materializations that are not a list/],
    ["null materialization", { ...materializedUnobserved, interaction: { kind: "input", requiredInputModalityProfiles: [], materializations: [byKeyboard, null] } }, /materializations\[1\] is not a TransitionMaterialization/],
    ["materialization without id", { ...materializedUnobserved, interaction: { kind: "input", requiredInputModalityProfiles: [], materializations: [{ ...byKeyboard, id: "" }] } }, /materializations\[0\] is not a TransitionMaterialization/],
    ["materialization without modality", { ...materializedUnobserved, interaction: { kind: "input", requiredInputModalityProfiles: [], materializations: [{ ...byKeyboard, modality: null }] } }, /materializations\[0\] is not a TransitionMaterialization/],
    ["materialization without steps", { ...materializedUnobserved, interaction: { kind: "input", requiredInputModalityProfiles: [], materializations: [{ ...byKeyboard, steps: undefined }] } }, /materializations\[0\] is not a TransitionMaterialization/],
    ["repeated materialization", { ...materializedUnobserved, interaction: { kind: "input", requiredInputModalityProfiles: [], materializations: [byKeyboard, byKeyboard] } }, /declares TransitionMaterialization urn:test:by-keyboard twice/],
    ["null observation", { ...materializedUnobserved, observation: null }, /observation that is not an object/],
    ["observation without surface", { ...constrainedObserved, observation: { event: { id: "e" }, bindings: [] } }, /without a valid Surface/],
    ["observation without event", { ...constrainedObserved, observation: { surface: { id: "s" }, bindings: [] } }, /without a valid ObservationEvent/],
    ["observation without bindings", { ...constrainedObserved, observation: { surface: { id: "s" }, event: { id: "e" } } }, /without a bindings list/],
    ["retired activation-only shape", { ...base, id: "legacy", sequence: 0, kind: "transition", transition: { id: "t", from: vertex.id, to: target.id }, from: vertex, to: target, effects: [], surface: { id: "s" }, activation: { requiredInputModalityProfiles: [] } }, /must declare an interaction object/]
  ];
  for (const [name, operation, problem] of malformed) {
    assert.match(planTransitionProblem(plan(operation as JourneyPlanOperation)) ?? "", problem, name);
  }
});

test("a malformed transition never starts: no executor session is created", async () => {
  const recording = recordingExecutor();
  await assert.rejects(
    runJourney({
      plan: plan({ ...materializedUnobserved, interaction: { kind: "input", requiredInputModalityProfiles: [], materializations: [] } } as unknown as JourneyPlanOperation),
      inputModes: [{ id: "mode" }],
      executor: recording.executor
    }),
    /Transition operation move declares neither required InputModalityProfiles nor a TransitionMaterialization/
  );
  assert.equal(recording.sessions(), 0);
});

test("a transition without required InputModalityProfiles asks the selector and runs its declared materialization", async () => {
  for (const operation of [materializedUnobserved, materializedObserved]) {
    const recording = recordingExecutor();
    let asked = 0;
    const chosen = operation.interaction.kind === "input" ? operation.interaction.materializations[0]! : byKeyboard;
    const result = await runJourney({
      plan: plan(operation),
      inputModes: [{ id: "mode", selectInputModality: () => { asked++; return { inputModeId: "mode", modality: chosen.modality, materialization: chosen }; } }],
      executor: recording.executor
    });
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.equal(asked, 1, operation.id);
    assert.deepEqual(recording.performed, [{ inputModeId: "mode", modality: chosen.modality, materialization: chosen }]);
    assert.equal(Object.hasOwn(recording.performed[0] as object, "inputModalityProfile"), false);
  }
});

test("no-input transitions never invoke the modality selector, with or without observation", async () => {
  for (const operation of [noInputObserved, noInputUnobserved]) {
    const recording = recordingExecutor();
    let asked = 0;
    const result = await runJourney({
      plan: plan(operation),
      inputModes: [{ id: "mode", selectInputModality: () => { asked++; throw new Error("selector must not run"); } }],
      executor: recording.executor
    });
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.equal(asked, 0, operation.id);
    assert.deepEqual(recording.performed, [undefined]);
  }
});

test("an invalid selection for an unconstrained interaction is rejected before input", async () => {
  const selections: [string, unknown, RegExp][] = [
    ["no selection", null, /returned no valid input modality decision/],
    ["an InputModalityProfile", { modality: keyboard, materialization: byKeyboard, inputModalityProfile }, /declares no required InputModalityProfiles/],
    ["a null InputModalityProfile", { modality: keyboard, materialization: byKeyboard, inputModalityProfile: null }, /declares no required InputModalityProfiles/],
    ["no materialization", { modality: keyboard }, /needs a declared TransitionMaterialization/],
    ["an undeclared materialization", { modality: keyboard, materialization: { ...byKeyboard, id: "urn:test:invented" } }, /TransitionMaterialization urn:test:invented, which the transition does not declare/],
    ["a modality mismatch", { modality: pointer, materialization: byKeyboard }, /urn:test:by-keyboard is performed through urn:test:keyboard, not the selected urn:test:pointer/]
  ];
  for (const [name, selected, problem] of selections) {
    const recording = recordingExecutor();
    const result = await runJourney({ plan: plan(materializedUnobserved), inputModes: [{ id: "mode", selectInputModality: () => selected as never }], executor: recording.executor });
    assert.equal(result.ok, false, name);
    assert.match(result.errors[0]!.message, problem, name);
    assert.deepEqual(recording.performed, [], name);
  }
});

test("a selector cannot alter a declared materialization: the executor gets the plan's canonical object", async () => {
  const recording = recordingExecutor();
  const altered = { ...byKeyboard, steps: [{ id: "urn:test:injected", kind: "shortcut" as const }], modality: { ...keyboard, label: "Injected" } };
  const result = await runJourney({
    plan: plan(materializedUnobserved),
    inputModes: [{ id: "mode", selectInputModality: () => ({ inputModeId: "other", modality: { ...keyboard, label: "Injected" }, materialization: altered }) }],
    executor: recording.executor
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const [decision] = recording.performed as { materialization: unknown; modality: unknown; inputModeId: string }[];
  assert.equal(decision!.materialization, byKeyboard, "the plan's own object, not the selector's copy");
  assert.equal(decision!.modality, byKeyboard.modality);
  assert.equal(decision!.inputModeId, "mode");
});

test("validateTransitionDecision receives the exact original immutable operation through routedExecutor before input", async () => {
  const recording = recordingExecutor([byKeyboard.id]);
  const byIdentity = new Map<JourneyPlanOperation, JourneyExecutor>([[materializedUnobserved, recording.executor]]);
  const routed = routedExecutor((operation) => {
    const found = byIdentity.get(operation);
    if (!found) throw new Error(`Routing failed: received a copied operation ${operation.id}`);
    return found;
  });

  const rejected = await runJourney({
    plan: plan(materializedUnobserved),
    inputModes: [{ id: "mode", selectInputModality: () => ({ inputModeId: "mode", modality: pointer, materialization: byPointer }) }],
    executor: routed
  });
  assert.equal(rejected.ok, false);
  assert.match(rejected.errors[0]!.message, /recording does not perform urn:test:by-pointer/);
  assert.deepEqual(recording.performed, [], "a runtime decision cannot bypass executor capability validation");
  assert.equal(recording.validated.length, 1);
  assert.strictEqual(recording.validated[0]!.operation, materializedUnobserved, "exact original plan operation reference");
  assert.strictEqual(recording.validated[0]!.decision.materialization, byPointer);

  // Runtime validation also runs for profile-constrained transitions, not only unconstrained ones.
  const constrainedWithPointer: TransitionPlanOperation = {
    ...constrainedObserved,
    interaction: {
      kind: "input",
      requiredInputModalityProfiles: [{ id: "p-ptr", modalities: [pointer] }],
      materializations: [byPointer]
    }
  };
  const recording2 = recordingExecutor([byKeyboard.id]);
  const routed2 = routedExecutor((op) => {
    assert.strictEqual(op, constrainedWithPointer);
    return recording2.executor;
  });
  const rejectedConstrained = await runJourney({
    plan: plan(constrainedWithPointer),
    inputModes: [{ id: "mode", selectInputModality: () => ({ inputModeId: "mode", inputModalityProfile: { id: "p-ptr", modalities: [pointer] }, modality: pointer, materialization: byPointer }) }],
    executor: routed2
  });
  assert.equal(rejectedConstrained.ok, false);
  assert.match(rejectedConstrained.errors[0]!.message, /recording does not perform urn:test:by-pointer/);
  assert.deepEqual(recording2.performed, []);
});

test("effects are verified for both interactive unobserved transitions and no-input transitions", async () => {
  const effect = { id: "urn:test:effect", producedRefs: [], consumedRefs: [], produced: [], consumed: [] };
  const withEffect: TransitionPlanOperation = { ...materializedUnobserved, effects: [effect] };
  const inputModes = [{ id: "mode", selectInputModality: () => ({ inputModeId: "mode", modality: keyboard, materialization: byKeyboard }) }];
  await assert.rejects(runJourney({ plan: plan(withEffect), inputModes, executor: recordingExecutor().executor }), /declares effects urn:test:effect but no environment verifies them/);
  const verified: unknown[] = [];
  const result = await runJourney({
    plan: plan(withEffect, { ...noInputUnobserved, id: "no-input-effect", sequence: 1, effects: [effect] }),
    inputModes,
    executor: recordingExecutor().executor,
    environment: { verifyEffect: ({ operation, effect: e, decision }) => { verified.push([operation.id, e.id, decision?.materialization?.id]); } }
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(verified, [["move", "urn:test:effect", byKeyboard.id], ["no-input-effect", "urn:test:effect", undefined]]);
});
