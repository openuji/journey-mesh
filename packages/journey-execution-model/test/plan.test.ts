import assert from "node:assert/strict";
import test from "node:test";
import { immutableJourneyPlan, type JourneyPlan, type StatePlanOperation } from "../src/index.js";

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
