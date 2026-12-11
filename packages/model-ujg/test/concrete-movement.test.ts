import assert from "node:assert/strict";
import { isDeepStrictEqual as same } from "node:util";
import test from "node:test";
import {
  immutableJourneyPlan, keyboardInputModalityId, nextItemMoveKindId, nextStopMoveKindId,
  type ResolvedMaterializationStep, type ResolvedTransitionMaterialization
} from "@journey-mesh/execution-model";
import { parsePlaywrightKeyboard, resolveKey } from "../../executor-playwright/src/keyboard.js";
import { keyboardOnlyModalitySelector } from "../../modality-selectors/src/index.js";
import { operabilityObserver } from "../../observer-operability/src/index.js";
import { declaredInputModalityDecision } from "../../runner/src/input-modes/declared-decision.js";
import { loadUjgDocumentGraph } from "../src/imports.js";
import { lowerStep } from "../src/lowering/lower.js";
import { buildUjgModel } from "../src/model/build.js";
import { replay, type ReplayedInstruction } from "../src/planner/replay.js";
import { candidateRef, refersTo } from "../src/planner/resolver.js";
import type { Candidate } from "../src/semantics/candidates.js";
import { journeyOccurrence, withJourney, type Configuration } from "../src/semantics/configuration.js";
import { createKernel, type SemanticKernel } from "../src/semantics/kernel.js";
import { calculate, applyLifecycle } from "../src/semantics/lifecycle.js";
import { adjacencyRule } from "../src/semantics/rules/adjacency.js";
import { localMovement } from "../src/semantics/rules/transition.js";

const model = buildUjgModel(await loadUjgDocumentGraph(new URL("./fixtures/ed/executable/concrete-files.yamlld", import.meta.url)));
const core = createKernel(model);
const session = { personaId: "urn:persona:reader", touchpointId: "urn:touchpoint:files" };
const open = { session, entry: "urn:entry:files" };
const collection = model.stateCollections.get("urn:collection:files")!;
const [edge] = collection.memberTransitions;
const declaration = model.transitions.get(edge)!;
const row = (key: string) => ({ scope: "files/main", surface: "urn:surface:file", key });
type Row = ReturnType<typeof row>;
const [a, b, c] = ["A", "B", "C"].map(row);
// Handwritten realization. The inventory, fixture expectation and probe results have independent inputs.
const objective = { edge, direction: "forward" as const, from: a, to: b };
const realization = { initial: a, recognized: [b, a, c], expected: objective };
type Start = { row: Row; locator: string; object: string; role: string; modality: string };
const focus: Start = { row: a, locator: "urn:locator:file", object: "self", role: "row", modality: keyboardInputModalityId };
const tabStep = { id: "tab/1", kind: "move", moveKind: { id: nextStopMoveKindId, type: "focus" } } as const;
const attempt = {
  preparation: "files-fixture/1", id: "probe-tab", edge, direction: "forward", start: focus, reached: b, steps: [tabStep]
};
type Attempt = Omit<typeof attempt, "steps"> & { steps: readonly ResolvedMaterializationStep[] };
const stalled: Attempt = { ...attempt, id: "probe-arrow", reached: a,
  steps: [{ id: "urn:step:arrow", kind: "move", moveKind: { id: nextItemMoveKindId, type: "focus" } }] };
type ConcreteCandidate = Candidate & { movement: typeof objective };

function bind(configuration: Configuration, id: string, instance: Row) {
  const stay = { ...journeyOccurrence(configuration, id), instance };
  return withJourney(configuration, stay);
}

function stayAt(configuration: Configuration, id: string) {
  const stay = journeyOccurrence(configuration, id);
  assert.ok("instance" in stay, "missing concrete stay binding");
  return { journey: id, vertex: stay.vertex, stay: stay.vertexOccurrence, instance: stay.instance as Row };
}

function offers(before: Configuration): ConcreteCandidate[] {
  const structural = core.candidates(before).find(item => item.rule === "state-collection" && item.edge === edge &&
    (item.direction === undefined || item.direction === realization.expected.direction));
  if (!structural) return [];
  const stay = stayAt(before, structural.source);
  assert.deepEqual([declaration.kind, declaration.from, declaration.to], ["adjacent", collection.member, collection.member]);
  if (!same(stay.instance, realization.expected.from)) return [];
  const { reason, ...fields } = structural;
  assert.ok(reason && !structural.supported);
  return [{ ...fields, direction: realization.expected.direction, supported: true, movement: realization.expected }];
}

function concreteRef(candidate: ConcreteCandidate) {
  return { ...candidateRef(candidate), sourceStay: candidate.sourceVertex, movement: candidate.movement };
}
type ConcreteRef = ReturnType<typeof concreteRef>;

// Test-only adapter for one flat member crossing. Production replay independently opens and offers again.
// Capture the actual replaced stay before binding it, so a copied source key is visible in the experiment.
function experiment(recognized = realization.recognized) {
  const structuralChanges: Configuration[] = [];
  function offered(before: Configuration, candidate: Candidate) {
    const found = offers(before).find(item => refersTo(candidate, item) && same(item, candidate));
    assert.ok(found, "no matching concrete source/offer");
    return found;
  }
  const kernel = {
    ...core,
    open(ref) {
      const bare = core.open(ref);
      const [leaf] = core.observableLeaves(bare);
      const matches = recognized.filter(row => same(row, realization.initial));
      assert.equal(matches.length, 1, "expected source needs one recognized instance");
      return bind(bare, leaf.id, matches[0]);
    },
    candidates: offers, permittedMoves: offers,
    denialFor(before, candidate) { offered(before, candidate); return undefined; },
    apply(before, candidate) {
      const selected = offered(before, candidate);
      const intent = localMovement(model, before, selected);
      assert.equal(intent.kind, "enter");
      const replaced = applyLifecycle(before, calculate({ model, before, candidate }, intent));
      structuralChanges.push(replaced);
      return bind(replaced, candidate.source, selected.movement.to);
    },
    instruction(before, candidate) {
      const selected = offered(before, candidate);
      const raw = adjacencyRule.instruction(model, before, selected);
      const instruction = { ...raw.instruction, concrete: concreteRef(selected) };
      return { ...raw, instruction };
    }
  } satisfies SemanticKernel;
  return { kernel, structuralChanges };
}

function proposal(recognized = realization.recognized) {
  const kernel = experiment(recognized).kernel;
  const [selected] = kernel.permittedMoves(kernel.open(open));
  assert.ok(selected, "resolver could not select the expected movement");
  return structuredClone(concreteRef(selected));
}

function replayOne(ref: ConcreteRef, fixture = experiment()) {
  const configurations: Configuration[] = [];
  function capture(config: Configuration) {
    configurations.push(config);
    return config;
  }
  const { kernel, structuralChanges } = fixture;
  const result = replay(model, { name: "file-neighbor" }, [{
    name: "first neighbor", steps: [{ open }, { session, move: ref }]
  }], { ...kernel, open: ref => capture(kernel.open(ref)), apply: (before, selected) => capture(kernel.apply(before, selected)) });
  return { configurations, structuralChanges, ...result };
}

function projectedRef(item: ReplayedInstruction) {
  assert.ok(item.instruction.kind === "transition" && "concrete" in item.instruction);
  return item.instruction.concrete as ConcreteRef;
}

function projectCheckpoint(item: ReplayedInstruction, configuration: Configuration) {
  assert.equal(item.instruction.kind, "state");
  const point = stayAt(configuration, item.occurrence);
  assert.equal(item.instruction.vertex, point.vertex);
  return { checkpoint: item.checkpoint, ...point };
}

// The verifier reads the candidate projected by replay, both actual configurations and the emitted checkpoint.
// An expected key copied directly onto an operation would bypass these checks.
function verify(ref: ConcreteRef, result: ReturnType<typeof replayOne>, point: ReturnType<typeof projectCheckpoint>) {
  const [move] = result.moves;
  const projected = projectedRef(result.instructions[move.instructionIndex]);
  const [before, after] = result.configurations;
  const source = stayAt(before, move.source), destination = stayAt(after, move.source);
  assert.deepEqual(ref, projected, "resolver reference differs from replay-selected candidate");
  assert.deepEqual([move.sourceVertex, source.stay, source.instance], [ref.sourceStay, ref.sourceStay, projected.movement.from], "source identity");
  assert.deepEqual(destination.instance, projected.movement.to, "destination identity");
  assert.notEqual(source.stay, destination.stay);
  assert.deepEqual(point, { ...destination, checkpoint: result.instructions[move.atInstruction!].checkpoint }, "checkpoint projection");
}

function lower(item: ReplayedInstruction, sequence: number) {
  return lowerStep(model, item.instruction, {
    sequence, entry: item.entry, actorId: item.session.personaId, touchpointId: item.session.touchpointId, references: item.references
  });
}

type Origin = { kind: "authored"; document: string } | { kind: "prepared"; preparation: string; attempt: string };
type Alternative = {
  id: string; origin: Origin; modality: string; start: Start; steps: readonly ResolvedMaterializationStep[]
};

function preparedRoutes(movement: typeof objective, observations: readonly Attempt[], recognized: readonly Row[]): Alternative[] {
  return observations.filter(probe =>
    probe.edge === movement.edge && probe.direction === movement.direction && same(probe.start.row, movement.from) &&
    same(probe.reached, movement.to) && [movement.from, movement.to].every(row => recognized.some(item => same(item, row)))
  ).map(probe => ({
    id: probe.id, origin: { kind: "prepared", preparation: probe.preparation, attempt: probe.id },
    modality: probe.start.modality, start: probe.start, steps: probe.steps
  }));
}

function authored(primary: ResolvedTransitionMaterialization, source: Row): Alternative {
  assert.ok(primary.startLocator?.role);
  return {
    id: primary.id, origin: { kind: "authored", document: model.documentId }, modality: primary.modality.id,
    start: { row: source, locator: primary.startLocator.id, object: "self", role: primary.startLocator.role, modality: primary.modality.id },
    steps: primary.steps
  };
}

function compile(observations: Attempt[] = [stalled, attempt], recognized = realization.recognized) {
  const ref = proposal(recognized), result = replayOne(ref, experiment(recognized));
  const [move] = result.moves, [before, after] = result.configurations;
  const initial = projectCheckpoint(result.instructions[0], before);
  const point = projectCheckpoint(result.instructions[move.atInstruction!], after);
  verify(ref, result, point);
  const operations = result.instructions.map(lower);
  const operation = operations[move.instructionIndex];
  assert.ok(operation.kind === "transition" && operation.interaction.kind === "input");
  const concrete = projectedRef(result.instructions[move.instructionIndex]).movement;
  const { materializations } = operation.interaction;
  const prepared = preparedRoutes(concrete, observations, recognized);
  const split = { ...operation.interaction, preparedRoutes: prepared };
  const alternatives = [...materializations.map(item => authored(item, concrete.from)), ...prepared];
  const transition = { ...operation, concrete, interaction: { kind: "input" as const,
    requiredInputModalityProfiles: operation.interaction.requiredInputModalityProfiles, alternatives } };
  const sourceState = operations[0], destinationState = operations[move.atInstruction!];
  assert.ok(sourceState.kind === "state" && destinationState.kind === "state");
  // Keep the experimental operations outside the public JourneyPlan operation list.
  const experimental = [{ ...sourceState, concrete: initial }, transition, { ...destinationState, concrete: point }] as const;
  const plan = immutableJourneyPlan({
    id: "files", operations, experiment: { operations: experimental, split }
  });
  const frozen = plan.operations[move.instructionIndex];
  assert.ok(frozen.kind === "transition");
  return { result, plan, operation: frozen, concrete, observations,
    missing: [concrete.from, concrete.to].filter(row => !recognized.some(item => same(item, row))) };
}

type Choice = Pick<Alternative, "id" | "origin" | "modality">;
function authorize(alternatives: readonly Alternative[], choice: Choice) {
  const selected = alternatives.filter(item => item.id === choice.id && same(item.origin, choice.origin) && item.modality === choice.modality);
  assert.equal(selected.length, 1, "unknown or ambiguous alternative/provenance");
  return selected[0];
}

// Both layouts feed the same move-step consumer. Use the executor's actual key mapping with a recording input sink.
const keyboard = parsePlaywrightKeyboard({ moves: { "operability:nextItem": { row: "ArrowDown" } } });
async function recordInput(authorized: Alternative, actualStart: typeof focus, press: (key: string) => void) {
  assert.deepEqual(actualStart, authorized.start, "starting context");
  const gestures: string[] = [];
  for (const step of authorized.steps) {
    assert.ok(step.kind === "move" && step.moveKind);
    const key = await resolveKey(keyboard.moves[step.moveKind.id], async role => role === actualStart.role);
    assert.ok(key);
    press(key);
    gestures.push(key);
  }
  return { alternative: authorized.id, origin: authorized.origin, start: actualStart, gestures };
}

test("one declared crossing compiles from scoped inventory to two stays, one move and two checkpoints", t => {
  const { plan, operation, result, concrete } = compile();
  const bare = core.open(open), [leaf] = core.observableLeaves(bare);
  const discovery = core.candidates(bare).find(item => item.edge === edge)!;
  assert.equal("instance" in leaf, false);
  assert.equal(core.denialFor(bare, discovery)?.kind, "unsupported");
  assert.throws(() => core.apply(bare, discovery));
  assert.deepEqual(result.instructions.map(item => item.instruction.kind), ["state", "transition", "state"]);
  const [move] = result.moves;
  const [first, last] = result.configurations.map(config => stayAt(config, move.source));
  assert.deepEqual([first.instance, last.instance], [a, b]);
  assert.deepEqual(stayAt(result.structuralChanges[0], move.source), { ...last, instance: a });
  assert.deepEqual([first.stay, last.stay, move.sourceVertex], ["o2", "o3", "o2"]);
  const rawInstruction = adjacencyRule.instruction(model, bare, offers(result.configurations[0])[0]).instruction;
  assert.deepEqual(rawInstruction, { kind: "transition", transition: edge, direction: "operability:forward", sourceStates: [leaf.vertex] });
  assert.deepEqual(result.instructions[move.atInstruction!].instruction, { kind: "state", vertex: leaf.vertex });
  assert.ok(!("concrete" in operation) && !("concrete" in move));
  assert.deepEqual([operation.from.id, operation.to.id], [leaf.vertex, leaf.vertex]);
  const states = plan.operations.filter(item => item.kind === "state");
  assert.equal(states.length, 2);
  assert.deepEqual(states[0].target, states[1].target);
  assert.equal(states[1].target.bindings[0].surfaceInstanceResolver?.instanceKeyFeature.name, "file-id");
  assert.equal(states[1].target.expectedMatchCount, 3);
  const [initial, transition, destination] = plan.experiment.operations;
  assert.deepEqual([initial.concrete.instance, destination.concrete.instance], [a, b]);
  // Both handwritten attempts have the same roster count; only the second reports the checkpoint's scoped key.
  assert.deepEqual([stalled, attempt].map(probe => same(probe.reached, destination.concrete.instance)), [false, true]);
  assert.ok(Object.isFrozen(transition.interaction.alternatives[1].start.row));
  if (process.env.DUMP_CONCRETE_MOVEMENT === "1") {
    t.diagnostic(JSON.stringify({ configurations: [first, last], production: operation, transition, checkpoints: [initial.concrete, destination.concrete],
      split: plan.experiment.split, concrete }, null, 2));
  }
});

function witnesses() {
  const ref = proposal(), result = replayOne(ref);
  const [move] = result.moves;
  const point = projectCheckpoint(result.instructions[move.atInstruction!], result.configurations[1]);
  return { ref, result, point };
}

test("a corrupted source identity is rejected even when the State and stay match", () => {
  const ref = proposal(), fixture = experiment();
  const openBound = fixture.kernel.open;
  fixture.kernel.open = entry => bind(openBound(entry), ref.source, { ...a, scope: "files/archive" });
  assert.throws(() => replayOne(ref, fixture), /not a current supported candidate/);
});

test("a corrupted destination identity is rejected with a fresh, structurally correct stay", () => {
  const ref = proposal(), fixture = experiment();
  const applyBound = fixture.kernel.apply;
  fixture.kernel.apply = (before, move) => bind(applyBound(before, move), move.source, c);
  const result = replayOne(ref, fixture);
  const point = projectCheckpoint(result.instructions[result.moves[0].atInstruction!], result.configurations[1]);
  assert.deepEqual(point.instance, c);
  assert.throws(() => verify(ref, result, point), /destination identity/);
});

test("production replay rejects a different edge but accepts stale stays and substituted endpoints in a resolver reference", () => {
  const ref = proposal();
  assert.throws(() => replayOne({ ...ref, edge: "absent" }), /not a current supported candidate/);
  const offered = offers(experiment().kernel.open(open))[0];
  const other = { ...offered, movement: { ...objective, to: c } };
  assert.deepEqual(candidateRef(offered), candidateRef(other));
  assert.deepEqual([other, offered].filter(item => refersTo(ref, item)), [other, offered]);
  for (const corrupt of [{ ...ref, sourceStay: "old" }, { ...ref, movement: other.movement }]) {
    const result = replayOne(corrupt);
    const [move] = result.moves;
    const point = projectCheckpoint(result.instructions[move.atInstruction!], result.configurations[1]);
    assert.deepEqual(point.instance, b);
    assert.throws(() => verify(corrupt, result, point), /resolver reference/);
  }
});

test("a corrupted checkpoint projection fails against the replayed destination", () => {
  const { ref, result, point } = witnesses();
  for (const corrupt of [{ ...point, instance: a }, { ...point, stay: ref.sourceStay }]) {
    assert.throws(() => verify(ref, result, corrupt), /checkpoint projection/);
  }
});

test("missing and misdirected observations retain the same expected movement and authored primary", () => {
  const wrong = { ...attempt, reached: c };
  for (const observations of [[], [stalled, wrong]]) {
    const { concrete, plan, observations: retained } = compile(observations);
    assert.deepEqual(concrete, objective);
    assert.deepEqual(retained, observations);
    assert.deepEqual(plan.experiment.split.materializations.map(item => item.id), ["urn:material:arrow"]);
    assert.deepEqual(plan.experiment.split.preparedRoutes, []);
  }
  const absent = compile([attempt], [a, c]);
  assert.deepEqual(absent.missing, [b]);
  assert.deepEqual(absent.concrete, objective);
  assert.deepEqual(absent.plan.experiment.split.preparedRoutes, []);
  assert.throws(() => compile([], [b, c]), /expected source needs one recognized instance/);
  assert.deepEqual(compile().observations.map(probe => [probe.id, probe.reached.key]), [["probe-arrow", "A"], ["probe-tab", "B"]]);
});

test("the current selector and runner authorize the canonical authored primary only", async () => {
  const { operation, plan } = compile();
  const inputMode = keyboardOnlyModalitySelector();
  const execution = { runId: "files", executionId: "primary", inputMode, plan };
  const splitOperation = { ...operation, interaction: plan.experiment.split };
  const raw = await inputMode.selectInputModality!(splitOperation, execution);
  const [primary] = plan.experiment.split.materializations;
  const authorized = declaredInputModalityDecision(splitOperation, { ...raw, materialization: { ...raw.materialization, steps: [] } }, inputMode.id);
  assert.equal(authorized.materialization, primary);
  const [prepared] = plan.experiment.split.preparedRoutes;
  assert.throws(() => declaredInputModalityDecision(splitOperation, { ...raw, materialization: prepared }, inputMode.id), /does not declare/);
  assert.throws(() => declaredInputModalityDecision(splitOperation, { modality: raw.modality, preparedRoute: prepared }, inputMode.id), /needs a declared/);
  const observer = operabilityObserver({ id: "input" });
  const ready = { stage: "transition-ready", execution, operation };
  await observer.observeOperation!({ ...ready, decision: authorized });
  const output = observer.output({ runId: execution.runId, ok: true, resourceDisposition: { kind: "released" }, plan,
    assessments: [], executions: [], evidence: { executions: [] }, errors: [] });
  assert.equal(output.evidence.decisions[0].materializationId, primary.id);
  const routeOnly = { inputModeId: inputMode.id, modality: raw.modality, preparedRoute: prepared };
  assert.throws(() => observer.observeOperation!({ ...ready, decision: routeOnly }), /must name an InputModalityProfile or TransitionMaterialization/);
});

test("split and unified choices authorize by origin, verify starting focus and consume identical physical steps", async () => {
  const { plan, concrete } = compile();
  const { split, operations: [, transition] } = plan.experiment;
  const unified = transition.interaction.alternatives;
  const normalized = [...split.materializations.map(item => authored(item, concrete.from)), ...split.preparedRoutes];
  assert.deepEqual(normalized, unified);
  const [primary, prepared] = unified;
  for (const layout of [normalized, unified]) {
    const keys: string[] = [];
    for (const choice of [primary, prepared]) {
      const request = { ...choice, steps: [] };
      const selected = authorize(layout, request);
      const evidence = await recordInput(selected, focus, key => keys.push(key));
      assert.deepEqual(evidence.origin, choice.origin);
      assert.equal(evidence.alternative, choice.id);
      assert.deepEqual(evidence.gestures, keys.slice(-1));
    }
    assert.deepEqual(keys, ["ArrowDown", "Tab"]);
    for (const choice of [{ ...prepared, origin: primary.origin }, { ...prepared, id: "unknown" },
      { ...prepared, origin: { kind: "prepared", preparation: "other fixture", attempt: prepared.id } as const },
      { ...prepared, modality: "observability:pointer" }]) {
      assert.throws(() => authorize(layout, choice), /alternative\/provenance/);
    }
    for (const wrong of [{ ...focus, object: "rename button" }, { ...focus, row: c }, { ...focus, row: { ...a, scope: "archive" } }]) {
      await assert.rejects(recordInput(prepared, wrong, key => keys.push(key)), /starting context/);
    }
    assert.deepEqual(keys, ["ArrowDown", "Tab"]);
  }
  const filename = { ...focus, object: "filename", locator: "probe/filename", role: "link" };
  const [fromFilename] = compile([{ ...attempt, start: filename }]).plan.experiment.split.preparedRoutes;
  const keys: string[] = [];
  await assert.rejects(recordInput(fromFilename, focus, key => keys.push(key)), /starting context/);
  await recordInput(fromFilename, filename, key => keys.push(key));
  assert.deepEqual(keys, ["Tab"]);
});
