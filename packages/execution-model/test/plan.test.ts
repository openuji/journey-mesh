import assert from "node:assert/strict";
import test from "node:test";
import { entryOpeningProblem, immutableJourneyPlan, planCheckProblem, type JourneyPlan, type StatePlanOperation, type TransitionPlanOperation } from "../src/index.js";

function samplePlan(extensions?: Record<string, unknown>): JourneyPlan {
  const operation: StatePlanOperation = {
    id: "state-1",
    sequence: 0,
    kind: "state",
    actorId: "actor",
    touchpointId: "web",
    entry: { id: "entry", stateId: "state-1" },
    state: { id: "state-1", label: "Home" },
    surface: { id: "surface-1" },
    target: {
      expectedMatchCount: 1,
      bindings: [{
        id: "binding-1",
        surfaceId: "surface-1",
        eventId: "event-1",
        requiredInputModalityProfiles: [],
        locators: [{
          id: "loc-1",
          role: "main",
          features: [],
          contexts: [],
          ...(extensions ? { extensions } : {})
        }]
      }],
      observation: {
        stateId: "state-1",
        surfaceId: "surface-1",
        expectedMatchCount: 1,
        bindings: []
      }
    }
  };
  return { id: "plan-1", operations: [operation] };
}

test("immutableJourneyPlan detaches and deeply freezes a plan", () => {
  const plan = samplePlan({ selector: "#main" });
  const frozen = immutableJourneyPlan(plan);
  (plan.operations as StatePlanOperation[])[0].state.label = "Mutated";

  assert.equal((frozen.operations[0] as StatePlanOperation).state.label, "Home");
  assert.equal(Object.isFrozen(frozen), true);
  assert.equal(Object.isFrozen(frozen.operations), true);
  assert.equal(Object.isFrozen((frozen.operations[0] as StatePlanOperation).target.bindings[0].locators[0].extensions), true);
});

test("immutableJourneyPlan rejects non-JSON extensions and circular references", () => {
  assert.throws(() => immutableJourneyPlan(samplePlan({ invalid: new Map([["a", 1]]) })), /not a plain JSON object \(Map\)/);
  assert.throws(() => immutableJourneyPlan(samplePlan({ count: 1n })), /not JSON-serializable \(bigint\)/);
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.throws(() => immutableJourneyPlan(samplePlan(cyclic)), /circular reference/);
});

function transitionOp(id: string): TransitionPlanOperation {
  const vertex = { id: "state-1", type: "State" as const };
  return {
    id, sequence: 1, kind: "transition", actorId: "actor", touchpointId: "web",
    entry: { id: "entry", stateId: "state-1" },
    transition: { id, from: "state-1", to: "state-1" }, from: vertex, to: vertex,
    interaction: { kind: "none" },
    observation: { surface: { id: "surface-1" }, event: { id: "event-1" }, bindings: [] },
    effects: []
  };
}

test("planCheckProblem accepts valid checks (with or without target) and rejects malformed runtime data", () => {
  const base = samplePlan();
  const withTransition: JourneyPlan = { ...base, operations: [...base.operations, transitionOp("tx-1")] };
  assert.equal(planCheckProblem(base), undefined);
  assert.equal(planCheckProblem({ ...withTransition, checks: [] }), undefined);
  assert.equal(planCheckProblem({ ...withTransition, checks: [{ id: "c1", kind: "urn:check:a", at: "state-1" }] }), undefined);
  assert.equal(planCheckProblem({ ...withTransition, checks: [{ id: "c1", kind: "urn:check:a", at: "state-1", target: "tx-1", label: "Check" }] }), undefined);

  assert.match(planCheckProblem({ ...withTransition, checks: "not-array" as never })!, /must be an array/);
  assert.match(planCheckProblem({ ...withTransition, checks: [null as never] })!, /checks\[0\] must be an object/);
  assert.match(planCheckProblem({ ...withTransition, checks: [[] as never] })!, /checks\[0\] must be an object/);
  assert.match(planCheckProblem({ ...withTransition, checks: [{ id: "", kind: "k", at: "state-1" }] })!, /id must be a nonempty string/);
  assert.match(planCheckProblem({ ...withTransition, checks: [{ id: "c1", kind: " ", at: "state-1" }] })!, /kind must be a nonempty string/);
  assert.match(planCheckProblem({ ...withTransition, checks: [{ id: "c1", kind: "k", at: "" }] })!, /at must be a nonempty string/);
  assert.match(planCheckProblem({ ...withTransition, checks: [{ id: "c1", kind: "k", at: "state-1" }, { id: "c1", kind: "k", at: "state-1" }] })!, /Duplicate plan check c1/);
  assert.match(planCheckProblem({ ...withTransition, checks: [{ id: "c1", kind: "k", at: "missing" }] })!, /unknown state operation missing/);
  assert.match(planCheckProblem({ ...withTransition, checks: [{ id: "c1", kind: "k", at: "tx-1" }] })!, /must attach to a state operation, not transition tx-1/);
  assert.match(planCheckProblem({ ...withTransition, checks: [{ id: "c1", kind: "k", at: "state-1", target: "" }] })!, /target must be a nonempty string/);
  assert.match(planCheckProblem({ ...withTransition, checks: [{ id: "c1", kind: "k", at: "state-1", target: "missing" }] })!, /unknown target operation missing/);
  assert.match(planCheckProblem({ ...withTransition, checks: [{ id: "c1", kind: "k", at: "state-1", label: 42 as never }] })!, /label must be a string/);

  const ambiguousState: JourneyPlan = { ...base, operations: [...base.operations, ...base.operations] };
  assert.match(planCheckProblem({ ...ambiguousState, checks: [{ id: "c1", kind: "k", at: "state-1" }] })!, /ambiguous state operation state-1/);
  const ambiguousTarget: JourneyPlan = { ...base, operations: [...base.operations, transitionOp("tx-1"), transitionOp("tx-1")] };
  assert.match(planCheckProblem({ ...ambiguousTarget, checks: [{ id: "c1", kind: "k", at: "state-1", target: "tx-1" }] })!, /ambiguous target operation tx-1/);
});

test("entryOpeningProblem accepts valid opening instructions and rejects contradictory ones", () => {
  const op = samplePlan().operations[0]!;
  const binding = { id: "binding-1", value: "home" };
  const opening = { entry: { id: "outer", stateId: "outer-state" }, entryBinding: { id: "outer-binding", value: "outer-home" } };

  assert.equal(entryOpeningProblem(op), undefined);
  assert.equal(entryOpeningProblem({ ...op, opensEntry: false }), undefined);
  assert.equal(entryOpeningProblem({ ...op, entryBinding: binding, opensEntry: true }), undefined);
  assert.equal(entryOpeningProblem({ ...op, opensEntry: true, entryOpening: opening }), undefined);

  assert.match(entryOpeningProblem({ ...op, opensEntry: false, entryOpening: opening })!, /names an entry to open but does not open an entry/);
  assert.match(entryOpeningProblem({ ...op, entryOpening: opening })!, /names an entry to open but does not open an entry/);
  assert.match(entryOpeningProblem({ ...op, opensEntry: true })!, /opens an entry but has no entry binding to open/);
});
