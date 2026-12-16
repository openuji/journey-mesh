import assert from "node:assert/strict";
import test from "node:test";

import { candidateKey, candidateRef, type CandidateIdentity } from "../../src/graph/candidates.js";
import { concreteStructure, type ConcreteStructure } from "../../src/graph/concrete.js";
import type { Configuration } from "../../src/graph/configuration.js";
import { evaluate, perform, authorizedLifecycle } from "../../src/graph/kernel.js";
import { verifyLifecycle } from "../../src/graph/lifecycle.js";
import { movementOf } from "../../src/graph/movement.js";
import { memberAt, sameMember, sameScope, scopeKey, type ConcreteMember, type ConcreteScope } from "../../src/graph/position.js";
import { openConfiguration } from "../../src/graph/scope.js";
import { graphOf, occurrenceIn, offeredIn } from "../support/graph.js";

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
const evaluated = (configuration: Configuration) => evaluate(graph, configuration, structure);

test("a configuration is occurrence state only: the structure supplied for it never becomes part of it", () => {
  assert.deepEqual(Object.keys(open()).sort(), ["composites", "journeys", "next"]);
});

test("concrete member traversal offers distinct endpoints, preserves the Journey, and allocates fresh stays in both directions", () => {
  const start = open();
  const candidates = evaluated(start).offered.filter((item) => item.edge === "border");
  assert.deepEqual(candidates.map((item) => item.targetMember!.key), ["b", "c"]);
  const moved = perform(evaluated(start), candidates[0]!);
  const left = occurrenceIn(start, "j"), right = occurrenceIn(moved, "j");
  assert.equal(right.id, left.id);
  assert.equal(right.vertex, left.vertex);
  assert.notEqual(right.vertexOccurrence, left.vertexOccurrence);
  assert.deepEqual(right.member, { collection: "rows", key: "b" }, "a stay keeps no scope: the occurrences around it are its scope");
  const back = evaluated(moved).offered.find((item) => item.edge === "border" && item.direction === "backward")!;
  assert.equal(occurrenceIn(perform(evaluated(moved), back), "j").member!.key, "a");
  assert.throws(() => perform(evaluated(moved), candidates[0]!), /not offered/);
});

test("Journey-owned self-transition retains the member while creating a fresh stay", () => {
  const start = open();
  const again = evaluated(start).offered.find((item) => item.edge === "again")!;
  assert.ok(Object.isFrozen(again.targetMember));
  const moved = perform(evaluated(start), again);
  assert.deepEqual(memberAt(moved, occurrenceIn(moved, "j")), a);
  assert.notEqual(occurrenceIn(moved, "j").vertexOccurrence, occurrenceIn(start, "j").vertexOccurrence);
});

test("known boundaries offer no crossing; unknown relationships remain unresolved even with known membership", () => {
  const candidates = evaluated(open()).offered;
  assert.equal(candidates.some((item) => item.edge === "border" && item.direction === "backward"), false);
  const unknown = candidates.find((item) => item.edge === "next")!;
  assert.match(unknown.limit!, /destination.*unknown/);
  assert.throws(() => perform(evaluated(open()), unknown), /not supported/);
  // What is unknown is data, in the Graph's terms: the members the destination is among, in the scope of the source.
  assert.deepEqual(unknown.unknown, { kind: "members", collection: "rows", scope: a.scope });
  assert.deepEqual(candidates.filter((item) => item.unknown !== undefined).map((item) => item.edge), ["next"], "a movement to known members, or known to lead nowhere, lacks nothing");
});

test("authorization independently grounds scoped endpoints instead of trusting candidate fields", () => {
  const before = open();
  const candidate = evaluated(before).offered.find((item) => item.targetMember?.key === "b")!;
  for (const altered of [
    { ...candidate, from: { ...candidate.from, member: "c" } },
    { ...candidate, from: { ...candidate.from, scope: [{ journey: "other" }] } },
    { ...candidate, targetMember: a },
    { ...candidate, targetMember: { ...b, scope: [{ journey: "other" }] } }
  ]) assert.throws(() => authorizedLifecycle({ model: graph, structure, before, candidate: altered }, movementOf(graph, altered)), /Graph does not ground/);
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

test("every field of a candidate's identity separates it from another, and no other field does", () => {
  const from = { scope: a.scope, vertex: "row", member: "a", vertexOccurrence: "o2" };
  const candidate = { rule: "adjacent", edge: "border", source: "o1", from, targetMember: b, toEntry: "start", arrivals: [a], direction: "forward", child: "o3", required: false } as const;
  const others = {
    rule: "transition", edge: "next", source: "o4", from: { ...from, member: "c" }, targetMember: c, toEntry: "other", arrivals: [b], direction: "backward", child: "o5"
  } satisfies Record<keyof CandidateIdentity, unknown>;
  assert.deepEqual(Object.keys(candidateRef(candidate)).sort(), Object.keys(others).sort());
  for (const [name, other] of Object.entries(others)) assert.notEqual(candidateKey({ ...candidate, [name]: other }), candidateKey(candidate), name);
  assert.equal(candidateKey(candidateRef(candidate)), candidateKey({ ...candidate, limit: "claimed", target: "elsewhere" } as CandidateIdentity));
});

test("scopes and members are the same exactly when every part of their path is", () => {
  const list = { journey: "list", via: "frame" }, inA = { ...list, member: { collection: "rows", key: "a" } };
  const scopes: readonly ConcreteScope[] = [
    [], [{ journey: "list" }], [list], [{ ...list, journey: "other" }], [{ ...list, via: "panel" }], [inA], [{ ...inA, member: { ...inA.member, key: "b" } }], [{ ...inA, member: { ...inA.member, collection: "cells" } }], [inA, { journey: "card", via: "row" }]
  ];
  assert.equal(new Set(scopes.map(scopeKey)).size, scopes.length);
  for (const [left, scope] of scopes.entries()) for (const [right, other] of scopes.entries()) {
    assert.equal(sameScope(scope, structuredClone(other)), left === right, `${scopeKey(scope)} and ${scopeKey(other)}`);
    assert.equal(sameMember({ ...a, scope }, { ...a, scope: structuredClone(other) }), left === right);
  }
  assert.deepEqual([sameMember(a, b), sameMember(a, undefined), sameMember(undefined, undefined)], [false, false, true]);
});

test("a fresh stay anywhere in the result needs its authorized member, whether or not its Journey was to move", () => {
  const page = graphOf({
    root: { entries: { root: "frame" }, composites: { frame: ["list", "side"] } },
    list: { entries: { list: "row" }, states: { row: {} } },
    side: { entries: { side: "here" }, states: { here: {}, there: {} }, transitions: { go: { from: "here", to: "there" } } }
  }, { collections: { rows: { member: "row", memberTransitions: {} } } });
  const scope = [{ journey: "root" }, { journey: "list", via: "frame" }];
  const supplied = { arrivals: [{ entry: "list", scope, members: [{ collection: "rows", scope, key: "a" }] }] };
  const before = openConfiguration(page, { entry: "root" }, supplied);
  const candidate = offeredIn(page, before, "go", supplied);
  const movement = movementOf(page, candidate)!;
  const after = perform(evaluate(page, before, supplied), candidate);
  const { member, ...list } = occurrenceIn(after, "list");
  assert.equal(member!.key, "a");
  const replaced = (stay: typeof list) => ({ ...after, journeys: new Map([...after.journeys, [list.id, stay] as const]) });
  const verify = (result: typeof after) => verifyLifecycle({ model: page, structure: supplied, before, candidate }, movement, result);
  assert.doesNotThrow(() => verify(after));
  assert.doesNotThrow(() => verify(replaced({ ...list, vertexOccurrence: "o99", member } as typeof list)));
  assert.throws(() => verify(replaced({ ...list, vertexOccurrence: "o99" })), /go: fresh stay o99 at row did not establish its authorized concrete member/);
});

test("a stay cannot be carried over into another member: what contains it is part of where it is", () => {
  const list = graphOf({
    list: { entries: { list: "row" }, composites: { row: ["card"] } },
    card: { entries: { card: "shown" }, states: { shown: {} } }
  }, { collections: { rows: { member: "row", memberTransitions: { next: { from: "row", to: "row" } } } } });
  const scope = [{ journey: "list" }];
  const [first, second] = ["a", "b"].map((key) => ({ collection: "rows", scope, key }));
  const supplied = {
    arrivals: [{ entry: "list", scope, members: [first!] }], movements: [{ source: { scope, vertex: "row", member: "a" }, transition: "next", destinations: [second!] }]
  };
  const before = openConfiguration(list, { entry: "list" }, supplied);
  const candidate = offeredIn(list, before, "next", supplied);
  const after = perform(evaluate(list, before, supplied), candidate);
  const kept = occurrenceIn(before, "card"), fresh = occurrenceIn(after, "card"), row = after.composites.get(occurrenceIn(after, "list").vertexOccurrence)!;
  const carried = {
    ...after, composites: new Map([[row.id, { ...row, children: [kept.id] }]]),
    journeys: new Map([...after.journeys].filter(([id]) => id !== fresh.id)).set(kept.id, { ...kept, parentScope: row.id })
  };
  assert.throws(() => verifyLifecycle({ model: list, structure: supplied, before, candidate }, movementOf(list, candidate)!, carried), new RegExp(`retained stay ${kept.vertexOccurrence} changed its concrete member or scope`));
});

test("independent lifecycle postconditions reject changing a retained member or entering the wrong destination", () => {
  const before = open();
  const candidate = evaluated(before).offered.find((item) => item.targetMember?.key === "b")!;
  const movement = movementOf(graph, candidate)!;
  const after = perform(evaluated(before), candidate);
  const occurrence = occurrenceIn(after, "j");
  const wrong = { ...after, journeys: new Map([[occurrence.id, { ...occurrence, member: c }]]) };
  assert.throws(() => verifyLifecycle({ model: graph, structure, before, candidate }, movement, wrong), /authorized concrete member/);
  const retained = { ...before, journeys: new Map([[occurrence.id, { ...occurrenceIn(before, "j"), member: c }]]) };
  assert.throws(() => verifyLifecycle({ model: graph, structure, before, candidate }, movement, retained), /retained stay.*changed its concrete member/);
});
