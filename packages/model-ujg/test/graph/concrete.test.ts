import assert from "node:assert/strict";
import test from "node:test";

import { concreteStructure, type ConcreteMember, type ConcreteStructure } from "../../src/graph/concrete.js";
import { evaluate, perform, authorizedLifecycle } from "../../src/graph/kernel.js";
import { movementOf } from "../../src/graph/movement.js";
import { openConfiguration } from "../../src/graph/scope.js";
import { graphOf, occurrenceIn } from "../support/graph.js";

const graph = graphOf({ j: { entries: { start: "row" }, states: { row: {} }, transitions: { again: { from: "row", to: "row" } } } }, {
  collections: { rows: { member: "row", memberTransitions: { border: { kind: "adjacent", from: "row", to: "row" }, next: { from: "row", to: "row" } } } }
});
const member = (key: string): ConcreteMember => ({ collection: "rows", scope: [{ journey: "j" }], key });
const [a, b, c] = ["a", "b", "c"].map(member);
const source = { scope: a.scope, vertex: "row", member: "a" };
const structure: ConcreteStructure = { arrivals: [{ entry: "start", scope: a.scope, members: [a] }], movements: [
  { source, transition: "border", direction: "forward", destinations: [b, c] },
  { source, transition: "border", direction: "backward", destinations: [] },
  { source: { ...source, member: "b" }, transition: "border", direction: "backward", destinations: [a] }
] };
const open = () => openConfiguration(graph, { entry: "start" }, structure);

test("concrete member traversal offers distinct endpoints, preserves the Journey, and allocates fresh stays in both directions", () => {
  const start = open();
  const candidates = evaluate(graph, start).offered.filter((item) => item.edge === "border");
  assert.deepEqual(candidates.map((item) => item.targetMember!.key), ["b", "c"]);
  const moved = perform(evaluate(graph, start), candidates[0]!);
  const left = occurrenceIn(start, "j"), right = occurrenceIn(moved, "j");
  assert.equal(right.id, left.id);
  assert.equal(right.vertex, left.vertex);
  assert.notEqual(right.vertexOccurrence, left.vertexOccurrence);
  assert.equal(right.member!.key, "b");
  const back = evaluate(graph, moved).offered.find((item) => item.edge === "border" && item.direction === "backward")!;
  assert.equal(occurrenceIn(perform(evaluate(graph, moved), back), "j").member!.key, "a");
  assert.throws(() => perform(evaluate(graph, moved), candidates[0]!), /not offered/);
});

test("Journey-owned self-transition retains the member while creating a fresh stay", () => {
  const start = open();
  const again = evaluate(graph, start).offered.find((item) => item.edge === "again")!;
  const moved = perform(evaluate(graph, start), again);
  assert.deepEqual(occurrenceIn(moved, "j").member, a);
  assert.notEqual(occurrenceIn(moved, "j").vertexOccurrence, occurrenceIn(start, "j").vertexOccurrence);
});

test("known boundaries offer no crossing; unknown relationships remain unresolved even with known membership", () => {
  const candidates = evaluate(graph, open()).offered;
  assert.equal(candidates.some((item) => item.edge === "border" && item.direction === "backward"), false);
  const unknown = candidates.find((item) => item.edge === "next")!;
  assert.match(unknown.limit!, /destination.*unknown/);
  assert.throws(() => perform(evaluate(graph, open()), unknown), /not supported/);
});

test("authorization independently grounds scoped endpoints instead of trusting candidate fields", () => {
  const before = open();
  const candidate = evaluate(graph, before).offered.find((item) => item.targetMember?.key === "b")!;
  for (const altered of [
    { ...candidate, sourceMember: c },
    { ...candidate, targetMember: a },
    { ...candidate, targetMember: { ...b, scope: [{ journey: "other" }] } }
  ]) assert.throws(() => authorizedLifecycle({ model: graph, before, candidate: altered }, movementOf(graph, altered)), /Graph does not ground/);
});

test("supplied structural identities, directions, ownership and contradictory relationships are validated", () => {
  const invalid = [
    { members: [{ ...a, collection: "missing" }] },
    { members: [{ ...a, scope: [{ journey: "missing" }] }] },
    { members: [a, a] },
    { movements: [structure.movements![0]!, structure.movements![0]!] },
    { movements: [{ source, transition: "next", direction: "backward" as const, destinations: [b] }] },
    { movements: [{ source, transition: "next", destinations: [a] }] }
  ];
  for (const input of invalid) assert.throws(() => concreteStructure(graph, input), /unsupported-feature/);
  const detached = concreteStructure(graph, structure);
  assert.ok(Object.isFrozen(detached.movements![0]!.destinations[0]!.scope[0]));
});

test("arrival selection is authorized at entry and cannot subsequently identify an abstract stay", () => {
  assert.throws(() => openConfiguration(graph, { entry: "start", members: [b] }, structure), /Unauthorized arrival member/);
  const abstract = openConfiguration(graph, { entry: "start" });
  assert.equal(occurrenceIn(abstract, "j").member, undefined);
  assert.throws(() => openConfiguration(graph, { entry: "start", members: [a] }), /Unauthorized arrival member/);
});

test("independent lifecycle postconditions reject changing a retained member or entering the wrong destination", async () => {
  const { verifyLifecycle } = await import("../../src/graph/lifecycle.js");
  const before = open();
  const candidate = evaluate(graph, before).offered.find((item) => item.targetMember?.key === "b")!;
  const movement = movementOf(graph, candidate)!;
  const after = perform(evaluate(graph, before), candidate);
  const occurrence = occurrenceIn(after, "j");
  const wrong = { ...after, journeys: new Map([[occurrence.id, { ...occurrence, member: c }]]) };
  assert.throws(() => verifyLifecycle({ model: graph, before, candidate }, movement, wrong), /authorized concrete member/);
  const retained = { ...before, journeys: new Map([[occurrence.id, { ...occurrenceIn(before, "j"), member: c }]]) };
  assert.throws(() => verifyLifecycle({ model: graph, before, candidate }, movement, retained), /retained stay.*changed its concrete member/);
});
