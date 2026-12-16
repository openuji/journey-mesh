// How entered stays get their member: what contains a stay is identified before the stay itself, and nothing supplied, no
// member, several members and one member stay four different answers.
import assert from "node:assert/strict";
import test from "node:test";

import type { ArrivalMembers } from "../../src/graph/concrete.js";
import type { Configuration } from "../../src/graph/configuration.js";
import { evaluate, perform } from "../../src/graph/kernel.js";
import { stayOf, type ConcreteMember, type ConcreteScope } from "../../src/graph/position.js";
import { openConfiguration } from "../../src/graph/scope.js";
import { graphOf, occurrenceIn, taking } from "../support/graph.js";

/** A page of rows, each with a card of items, beside a panel of tabs that can show the list again. */
const model = graphOf({
  page: { entries: { lobby: "lobby", page: "frame" }, states: { lobby: {} }, composites: { frame: ["list", "panel"] }, transitions: { open: { from: "lobby", to: "frame" } } },
  list: { entries: { list: "row" }, states: { none: {} }, composites: { row: ["card"] }, transitions: { clear: { from: "row", to: "none" } } },
  card: { entries: { card: "item" }, states: { item: {} } },
  panel: { entries: { panel: "tab" }, states: { tab: { show: { kind: "composition", toEntry: "list" } } }, transitions: { turn: { from: "tab", to: "tab" } } }
}, { collections: { rows: { member: "row", memberTransitions: {} }, items: { member: "item", memberTransitions: {} }, tabs: { member: "tab", memberTransitions: {} } } });

const listScope: ConcreteScope = [{ journey: "page" }, { journey: "list", via: "frame" }];
const panelScope: ConcreteScope = [{ journey: "page" }, { journey: "panel", via: "frame" }];
const cardScope = (row?: string): ConcreteScope =>
  [{ journey: "page" }, { journey: "list", via: "frame", ...(row === undefined ? {} : { member: { collection: "rows", key: row } }) }, { journey: "card", via: "row" }];
const row = (key: string): ConcreteMember => ({ collection: "rows", scope: listScope, key });
const item = (of: string | undefined, key: string): ConcreteMember => ({ collection: "items", scope: cardScope(of), key });
const rows = (...keys: readonly string[]): ArrivalMembers => ({ entry: "list", scope: listScope, members: keys.map(row) });
const items = (of: string | undefined, ...keys: readonly string[]): ArrivalMembers => ({ entry: "card", scope: cardScope(of), members: keys.map((key) => item(of, key)) });
const noTabs: ArrivalMembers = { entry: "panel", scope: panelScope, members: [] };

/** Each row has its own items: none, several, one, and nothing supplied. */
const inventories = [rows("a", "b", "c", "d"), items("a"), items("b", "x", "y"), items("c", "z")];
const opened = (arrivals: readonly ArrivalMembers[], ...members: readonly ConcreteMember[]) => openConfiguration(model, { entry: "page", members }, { arrivals });

const keyIn = (configuration: Configuration, journey: string) => occurrenceIn(configuration, journey).member?.key;
const placed = (configuration: Configuration) => [keyIn(configuration, "list"), keyIn(configuration, "card")];

/** Each way `edge` can arrive: the members its candidate chooses, and where that puts the list and its card, or why it cannot. */
function arriving(before: Configuration, edge: string, arrivals: readonly ArrivalMembers[] = inventories) {
  const evaluation = evaluate(model, before, { arrivals });
  return evaluation.offered.filter((candidate) => candidate.edge === edge)
    .map((candidate) => [candidate.arrivals?.map(({ key }) => key), candidate.limit ?? placed(perform(evaluation, candidate))]);
}
const opening = (...arrivals: readonly ArrivalMembers[]) => arriving(openConfiguration(model, { entry: "lobby" }, { arrivals }), "open", arrivals);

test("a movement arrives at each row with that row's own items: none, several, one, or not known", () => {
  assert.deepEqual(opening(...inventories), [
    [["a"], "Collection arrival at card has no member"],
    [["b", "x"], ["b", "x"]],
    [["b", "y"], ["b", "y"]],
    [["c"], ["c", "z"]],
    [["d"], ["d", undefined]]
  ]);
});

test("an opening arrives at the members selected for it, and at a member nothing else competes with", () => {
  assert.deepEqual(placed(opened(inventories, row("b"), item("b", "y"))), ["b", "y"]);
  assert.deepEqual(placed(opened(inventories, row("c"))), ["c", "z"]);
  assert.throws(() => opened(inventories, row("c"), item("b", "y")), /Unauthorized arrival member y of items/);
});

test("what an evaluation shares, the choices of a candidate and the address of a stay, is closed to writing at every depth", () => {
  const closed = (value: unknown): boolean => typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(closed));
  const { offered } = evaluate(model, openConfiguration(model, { entry: "lobby" }, { arrivals: inventories }), { arrivals: inventories });
  assert.ok(offered.length === 5 && offered.every(closed));
  const inRow = opened(inventories, row("b"), item("b", "y")), address = stayOf(inRow, occurrenceIn(inRow, "card"));
  assert.equal(address.scope[1]!.member!.key, "b");
  assert.ok(closed(address));
});

test("an opening that several members or none could satisfy is refused, never opened without its identity", () => {
  assert.throws(() => opened([rows("a", "b")]), /Ambiguous arrival: the opening must select one of a of rows, b of rows$/);
  assert.throws(() => opened(inventories, row("b")), /Ambiguous arrival: the opening must select one of b of rows with x of items, b of rows with y of items$/);
  assert.throws(() => opened([rows()]), /Collection arrival at list has no member/);
  assert.throws(() => opened(inventories, row("a")), /Collection arrival at card has no member/);
});

test("what lies in an unidentified row stays unidentified, whatever is supplied for the rows it could be", () => {
  assert.deepEqual(placed(opened([])), [undefined, undefined]);
  assert.deepEqual(placed(opened([items("a", "x"), items("b")])), [undefined, undefined]);
  assert.deepEqual(opening(items("a", "x"), items("b")), [[undefined, [undefined, undefined]]]);
  assert.deepEqual(placed(opened(inventories, row("d"))), ["d", undefined]);
  // Items supplied for no row in particular would be the items of every row.
  for (const arrival of [items(undefined), items(undefined, "x")]) assert.throws(() => opened([rows("a", "b"), arrival]), /Concrete scope card is not contained through row in list, which names no member/);
});

test("no member for a stay beside the choice leaves no choice: the movement is one limited candidate", () => {
  assert.deepEqual(opening(...inventories, noTabs), [[undefined, "Collection arrival at panel has no member"]]);
  assert.deepEqual(opening(rows(), noTabs), [[undefined, "Collection arrival at list has no member"]]);
});

test("a movement elsewhere, or to what is already current, arrives at no retained stay again", () => {
  const before = opened(inventories, row("b"), item("b", "y"));
  for (const edge of ["turn", "show"]) {
    assert.deepEqual(arriving(before, edge), [[undefined, ["b", "y"]]], edge);
    const after = taking(model, before, edge);
    for (const journey of ["list", "card"]) assert.deepEqual(occurrenceIn(after, journey), occurrenceIn(before, journey), `${edge}: ${journey}`);
  }
});

test("a sibling that enters its collection again arrives anew, in its own Journey occurrence", () => {
  const before = taking(model, opened(inventories, row("b"), item("b", "y")), "clear");
  assert.deepEqual(arriving(before, "show").map(([chosen]) => chosen), [["a"], ["b", "x"], ["b", "y"], ["c"], ["d"]]);
  const evaluation = evaluate(model, before, { arrivals: inventories });
  const after = perform(evaluation, evaluation.offered.find((candidate) => candidate.arrivals?.[0]!.key === "c")!);
  assert.equal(occurrenceIn(after, "list").id, occurrenceIn(before, "list").id);
  assert.notEqual(occurrenceIn(after, "list").vertexOccurrence, occurrenceIn(before, "list").vertexOccurrence);
});
