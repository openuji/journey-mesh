// Condition eligibility: which offered movements the circumstances select, judged by guards and sets alone. The
// candidates are written by hand: no Graph is evaluated and nothing here can permit or deny a movement.
import assert from "node:assert/strict";
import test from "node:test";

import { eligibilityOf, evaluateEligibility, guarded, type ConditionContext, type ConditionModel, type GuardedCandidate } from "../../src/modules/condition.js";
import { byId } from "../support/records.js";

const offered = (edge: string, guard?: string, conditionSets: readonly string[] = [], more: Partial<GuardedCandidate> = {}): GuardedCandidate =>
  ({ rule: "transition", edge, source: "o1", from: { scope: [{ journey: "j" }], vertex: "v", vertexOccurrence: "o2" }, required: false, conditionSets, ...(guard === undefined ? {} : { guard }), ...more });
const continuation = (edge: string, guard?: string, conditionSets?: readonly string[]) => offered(edge, guard, conditionSets, { rule: "exit-continuation", required: true });
const under = (candidates: readonly GuardedCandidate[], { intended = [], assumptions = {} }: Partial<ConditionContext>) => {
  const result = evaluateEligibility(candidates, { intended, assumptions });
  return {
    eligible: result.eligible.map(({ candidate, basis }) => `${candidate.edge} ${basis}`),
    excluded: result.excluded.map(({ candidate, kind, selectedEdge }) => [candidate.edge, kind, ...(selectedEdge === undefined ? [] : [selectedEdge])].join(" ")),
    unresolved: result.unresolved.map(({ candidate }) => candidate.edge),
    conflicted: result.conflicted.map(({ edge }) => edge),
    diagnostics: result.diagnostics.map(({ kind }) => kind)
  };
};
const nothing = { eligible: [], excluded: [], unresolved: [], conflicted: [], diagnostics: [] };
const a = offered("a", "is-a", ["one"]), b = offered("b", "is-b", ["one"]);

test("a guard and the sets of its edge are read from the Condition model, the sets in a stable order", () => {
  const model: ConditionModel = {
    conditions: byId({ id: "is-a" }), guards: new Map([["a", "is-a"]]),
    conditionSets: byId({ id: "z", transitions: ["a", "b"] }, { id: "m", transitions: ["b"] }, { id: "c", transitions: ["a"] })
  };
  const { conditionSets: _sets, guard: _guard, ...structure } = a;
  assert.deepEqual(guarded(model, structure), offered("a", "is-a", ["c", "z"]));
  assert.deepEqual(guarded(model, { ...structure, edge: "c" }), offered("c"));
});

test("a positive member of a set excludes its alternatives; intending and assuming it true is one premise", () => {
  for (const [context, basis] of [[{ intended: ["is-a"] }, "intended"], [{ assumptions: { "is-a": true } }, "assumed-true"], [{ intended: ["is-a"], assumptions: { "is-a": true } }, "intended"]] as const) {
    assert.deepEqual(under([a, b], context), { ...nothing, eligible: [`a ${basis}`], excluded: ["b set-alternative a"] });
  }
  assert.deepEqual(evaluateEligibility([a, b], { intended: ["is-a"], assumptions: {} }).eligible[0]!.resolvedSets, ["one"]);
});

test("a member is never inferred true by elimination, and nothing is wrong when every optional member is false", () => {
  assert.deepEqual(under([a, b], { assumptions: { "is-a": false } }), { ...nothing, excluded: ["a assumed-false"], unresolved: ["b"] });
  assert.deepEqual(under([a, b], { assumptions: { "is-a": false, "is-b": false } }), { ...nothing, excluded: ["a assumed-false", "b assumed-false"] });
});

test("outside a set, a positive guard admits its own movement and excludes no other", () => {
  assert.deepEqual(under([offered("intended", "is-a"), offered("plain"), offered("unknown", "is-u"), offered("assumed", "is-b")], { intended: ["is-a"], assumptions: { "is-b": true } }), {
    ...nothing, eligible: ["intended intended", "plain unguarded", "assumed assumed-true"], unresolved: ["unknown"]
  });
});

test("contradictory circumstances make a conflict, never a choice", () => {
  const same = [offered("a", "shared", ["one"]), offered("b", "shared", ["one"])];
  assert.deepEqual(under([a, b], { intended: ["is-a", "is-b"] }), { ...nothing, conflicted: ["a", "b"], diagnostics: ["multiple-intended"] });
  assert.deepEqual(under([a, b], { intended: ["is-a"], assumptions: { "is-b": true } }), { ...nothing, conflicted: ["a", "b"], diagnostics: ["competing-positive"] });
  assert.deepEqual(under(same, { intended: ["shared"] }), { ...nothing, conflicted: ["a", "b"], diagnostics: ["multiple-intended"] });
  assert.deepEqual(under([a], { intended: ["is-a"], assumptions: { "is-a": false } }), { ...nothing, conflicted: ["a"], diagnostics: ["intended-false-conflict"] });
  assert.deepEqual(under([offered("plain")], { intended: ["missing"], assumptions: { missing: false } }), { ...nothing, eligible: ["plain unguarded"], diagnostics: ["intended-false-conflict"] }, "even where nothing offered has that guard");
});

test("a conflict in one set of a movement taints it in its others, whose alternatives are not excluded by it", () => {
  const candidates = [offered("a", "is-a", ["one", "two"]), offered("b", "is-b", ["one"]), offered("c", "is-c", ["two"])];
  assert.deepEqual(under(candidates, { intended: ["is-a"], assumptions: { "is-c": true } }), { ...nothing, unresolved: ["b"], conflicted: ["a", "c"], diagnostics: ["competing-positive"] });
});

test("required movements need exactly one eligible: all false, unresolved and several are diagnosed", () => {
  const pair = [continuation("a", "is-a", ["one"]), continuation("b", "is-b", ["one"])];
  assert.deepEqual(under(pair, { assumptions: { "is-a": false, "is-b": false } }).diagnostics, ["all-false-required-set"]);
  assert.deepEqual(under([continuation("a", "is-a")], {}).diagnostics, ["unresolved-required"]);
  assert.deepEqual(under([continuation("a"), continuation("b")], {}).diagnostics, ["ambiguous-required"]);
  assert.deepEqual(under(pair, { intended: ["is-a"] }), { ...nothing, eligible: ["a intended"], excluded: ["b set-alternative a"] });
});

test("sets are judged where they are offered: the same set at two sources selects at each by itself", () => {
  const elsewhere = { ...b, source: "o5", from: { ...b.from, vertexOccurrence: "o6" } };
  assert.deepEqual(under([a, elsewhere], { intended: ["is-a"] }), { ...nothing, eligible: ["a intended"], unresolved: ["b"] });
});

test("eligibility says nothing of permission: what the Graph cannot perform is classified like everything else", () => {
  const limited = { ...a, limit: "cannot be performed" };
  const result = evaluateEligibility([limited, b], { intended: ["is-a"], assumptions: {} });
  assert.deepEqual(under([limited, b], { intended: ["is-a"] }), under([a, b], { intended: ["is-a"] }));
  assert.deepEqual([limited, b, offered("never evaluated")].map((item) => eligibilityOf(result, item)), [{ status: "eligible", basis: "intended" }, { status: "excluded", reason: "set one selected a" }, undefined]);
});

test("expanding one eligible transition into concrete destinations does not create a false Condition-set conflict", () => {
  const concrete = (key: string) => offered("move", "allowed", ["choice"], { targetMember: { collection: "rows", scope: [{ journey: "j" }], key } });
  const result = evaluateEligibility([concrete("a"), concrete("b"), offered("other", "otherwise", ["choice"])], { intended: ["allowed"], assumptions: {} });
  assert.equal(result.eligible.length, 2);
  assert.equal(result.excluded.length, 1);
  assert.deepEqual(result.diagnostics, []);
});

test("recognized falsity is distinct from an explicit assumed-false premise", () => {
  const result = evaluateEligibility([a], { intended: [], assumptions: {}, evidence: new Map([[a.from.vertexOccurrence, { "is-a": false }]]) });
  assert.equal(result.excluded[0]!.kind, "observed-false");
  assert.equal(result.excluded[0]!.reason, "guard is-a recognized as false");
});
