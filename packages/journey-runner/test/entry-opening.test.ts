import assert from "node:assert/strict";
import test from "node:test";

import { runJourney, type JourneyExecutor, type JourneyPlanOperation, type StatePlanOperation } from "../src/index.js";

const vertex = Object.freeze({ id: "urn:test:child-state", type: "State" as const });
const childEntry = Object.freeze({ id: "urn:test:child-entry", stateId: vertex.id });
const childBinding = Object.freeze({ id: "urn:test:child-binding", value: "child" });
const outer = Object.freeze({ entry: Object.freeze({ id: "urn:test:outer-entry", stateId: "urn:test:frame" }), entryBinding: Object.freeze({ id: "urn:test:outer-binding", value: "frame" }) });

function state(id: string, fields: Partial<StatePlanOperation> = {}): StatePlanOperation {
  return {
    id, sequence: 0, kind: "state", actorId: "urn:test:actor", touchpointId: "urn:test:touchpoint",
    entry: childEntry, entryBinding: childBinding, state: vertex, surface: { id: "urn:test:surface" },
    target: { expectedMatchCount: 0, bindings: [], observation: { stateId: vertex.id, surfaceId: "urn:test:surface", expectedMatchCount: 0, bindings: [] } },
    ...fields
  };
}

/** Runs operations and returns what the executor saw: each opening with the operation's own entry context. */
async function run(...operations: JourneyPlanOperation[]) {
  const calls: string[] = [];
  let sessions = 0;
  const executor: JourneyExecutor = {
    name: "recording",
    createSession() {
      sessions += 1;
      return {
        start() {}, close() {}, performTransition() {}, recordControlFlow() {},
        openEntry(operation) { calls.push(`open:${operation.id}:${operation.entryOpening?.entry.id ?? operation.entry.id}:${operation.entry.id}`); },
        assertState(operation) { calls.push(`state:${operation.id}`); }
      };
    }
  };
  const result = await runJourney({ runId: "run", plan: Object.freeze({ id: "urn:test:plan", operations: Object.freeze(operations) }), inputModes: [{ id: "inputMode" }], executor });
  return { calls, sessions, result };
}

test("an absent instruction keeps the implicit rule: open when the entry binding changes", async () => {
  const { calls } = await run(state("a"), state("b"));
  assert.deepEqual(calls, ["open:a:urn:test:child-entry:urn:test:child-entry", "state:a", "state:b"]);
});

test("opensEntry true opens even when the same entry is already open", async () => {
  const { calls } = await run(state("a"), state("b", { opensEntry: true }));
  assert.deepEqual(calls.filter((call) => call.startsWith("open")).map((call) => call.split(":")[1]), ["a", "b"]);
});

test("opensEntry false never opens, even when the entry binding changes", async () => {
  const { calls } = await run(state("a", { opensEntry: false }), state("b", { opensEntry: false, entryBinding: { id: "urn:test:other", value: "other" } }));
  assert.deepEqual(calls, ["state:a", "state:b"]);
});

test("an opening target opens the outer entry once while the operation keeps its own entry context", async () => {
  const { calls, result } = await run(state("a", { opensEntry: true, entryOpening: outer }), state("b"), state("c", { opensEntry: false }));
  assert.equal(result.ok, true);
  assert.deepEqual(calls, ["open:a:urn:test:outer-entry:urn:test:child-entry", "state:a", "open:b:urn:test:child-entry:urn:test:child-entry", "state:b", "state:c"]);
});

test("a contradictory or unopenable instruction fails before any session starts", async () => {
  for (const operation of [state("a", { entryOpening: outer }), state("a", { opensEntry: false, entryOpening: outer }), state("a", { opensEntry: true, entryBinding: undefined })]) {
    let sessions = 0;
    const executor: JourneyExecutor = { name: "never", createSession() { sessions += 1; throw new Error("must not start"); } };
    await assert.rejects(runJourney({ runId: "run", plan: Object.freeze({ id: "urn:test:plan", operations: Object.freeze([operation]) }), inputModes: [{ id: "inputMode" }], executor }), /entry/);
    assert.equal(sessions, 0);
  }
});
