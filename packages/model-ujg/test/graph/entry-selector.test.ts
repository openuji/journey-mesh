import assert from "node:assert/strict";
import test from "node:test";

import { concreteStructure, entryPositions, type ConcreteStructure } from "../../src/graph/concrete.js";
import { evaluate, perform } from "../../src/graph/kernel.js";
import { verifyLifecycle } from "../../src/graph/lifecycle.js";
import { movementOf, unauthorized } from "../../src/graph/movement.js";
import { memberAt } from "../../src/graph/position.js";
import { openConfiguration } from "../../src/graph/scope.js";
import { graphOf, occurrenceIn } from "../support/graph.js";

const graph = graphOf({
  source: { entries: { start: "link" }, states: { link: { open: { kind: "outgoing", entrySelector: "select" }, invoke: { kind: "invoking", entrySelector: "invoke-select" } } } },
  destination: { entries: { first: "a", second: "b" }, states: { a: {}, b: {} }, exits: ["done"], transitions: { finish: { from: "a", to: "done" } } },
  other: { entries: { other: "outside" }, states: { outside: {} } }
}, { selectors: { select: ["destination"], "invoke-select": [] } });
const source = { scope: [{ journey: "source" }], vertex: "link" };
const structure = (entries: readonly string[], selector = "select") => ({ selections: [{ source, selector, entries }] });

test("selector restrictions offer possible destinations without establishing selection evidence", () => {
  const configuration = openConfiguration(graph, { entry: "start" });
  const options = evaluate(graph, configuration).offered.filter((item) => item.edge === "open");
  assert.deepEqual(options.map((item) => [item.toEntry, item.established]), [["first", false], ["second", false]]);
  assert.deepEqual(movementOf(graph, options[0]!)!.kind, "depart");
  assert.equal(occurrenceIn(perform(evaluate(graph, configuration), options[0]!), "destination").vertex, "a");
});

test("a supplied entry resolution selects one permitted destination, known absence enters nothing, and ambiguity stays explicit", () => {
  const selected = openConfiguration(graph, { entry: "start" }, structure(["second"]));
  const [candidate] = evaluate(graph, selected).offered.filter((item) => item.edge === "open");
  assert.deepEqual([candidate!.toEntry, candidate!.established], ["second", true]);
  const absent = openConfiguration(graph, { entry: "start" }, structure([]));
  const [none] = evaluate(graph, absent).offered.filter((item) => item.edge === "open");
  assert.match(none!.limit!, /resolved no entry/);
  assert.throws(() => perform(evaluate(graph, absent), none!), /not supported/);
  const ambiguous = openConfiguration(graph, { entry: "start" }, structure(["first", "second"]));
  assert.equal(evaluate(graph, ambiguous).offered.filter((item) => item.edge === "open").every((item) => item.established === false), true);
});

test("a selection that was not supplied is information the movement lacks; one that was, even empty or ambiguous, lacks nothing", () => {
  const offered = (supplied?: ConcreteStructure, edge = "open") => evaluate(graph, openConfiguration(graph, { entry: "start" }, supplied)).offered.filter((item) => item.edge === edge);
  const lacking = { kind: "selection", selector: "select", source };
  assert.deepEqual(offered().map((item) => item.unknown), [lacking, lacking]);
  assert.deepEqual(offered(undefined, "invoke").map((item) => item.unknown), [{ ...lacking, selector: "invoke-select" }, { ...lacking, selector: "invoke-select" }], "an invocation's selector is the same");
  for (const entries of [["second"], [], ["first", "second"]]) {
    const candidates = offered(structure(entries));
    assert.ok(candidates.length > 0);
    assert.equal(candidates.every((item) => item.unknown === undefined), true, `selected [${entries}]`);
  }
  assert.deepEqual(offered(structure(["second"])).map((item) => item.established), [true]);
});

test("selector resolution validates ownership, restrictions and invocation exits, including independently stated movements", () => {
  assert.throws(() => concreteStructure(graph, structure(["other"])), /cannot select/);
  assert.throws(() => concreteStructure(graph, structure(["other"], "invoke-select")), /cannot select/);
  assert.throws(() => concreteStructure(graph, structure(["unknown"])), /cannot select/);
  const before = openConfiguration(graph, { entry: "start" }, structure(["first"]));
  const candidate = evaluate(graph, before).offered.find((item) => item.edge === "open")!;
  assert.match(unauthorized({ model: graph, before, candidate }, { kind: "depart", occurrence: candidate.source, entry: "second" })!, /does not ground depart/);
});

test("nested collection arrivals produce distinct candidates and fresh child occurrences through the ordinary lifecycle", () => {
  const nested = graphOf({
    root: { entries: { start: "before" }, states: { before: {} }, composites: { row: ["child"] }, transitions: { enter: { from: "before", to: "row" } } },
    child: { entries: { child: "item" }, states: { item: {} } }
  }, { collections: { rows: { member: "row", memberTransitions: {} }, items: { member: "item", memberTransitions: {} } } });
  const row = { collection: "rows", scope: [{ journey: "root" }], key: "b" };
  const scope = [{ journey: "root", member: { collection: "rows", key: "b" } }, { journey: "child", via: "row" }];
  const members = ["same", "other"].map((key) => ({ collection: "items", scope, key }));
  const before = openConfiguration(nested, { entry: "start" }, {
    movements: [{ source: { scope: row.scope, vertex: "before" }, transition: "enter", destinations: [row] }],
    arrivals: [{ entry: "child", scope, members }]
  });
  const candidates = evaluate(nested, before).offered;
  assert.equal(candidates.length, 2);
  assert.deepEqual(candidates.map((item) => item.arrivals![0]!.key).sort(), ["other", "same"]);
  for (const candidate of candidates) {
    const after = perform(evaluate(nested, before), candidate);
    assert.deepEqual(memberAt(after, occurrenceIn(after, "root")), row);
    assert.deepEqual(memberAt(after, occurrenceIn(after, "child")), candidate.arrivals![0]);
    assert.equal(occurrenceIn(after, "root").id, occurrenceIn(before, "root").id);
  }
});

test("nested arrival choices use the selected parent's scope, including singleton and empty destinations", () => {
  const model = graphOf({
    root: { entries: { start: "outside" }, states: { outside: {} }, composites: { frame: ["rows"] }, transitions: { open: { from: "outside", to: "frame" } } },
    rows: { entries: { rows: "row" }, composites: { row: ["items"] } },
    items: { entries: { items: "item" }, states: { item: {} } }
  }, { collections: { rows: { member: "row", memberTransitions: {} }, items: { member: "item", memberTransitions: {} } } });
  const scope = [{ journey: "root" }, { journey: "rows", via: "frame" }];
  const rows = ["a", "b", "c"].map((key) => ({ collection: "rows", scope, key }));
  const items = rows.map(({ key, collection }, index) => {
    const nested = [scope[0]!, { ...scope[1]!, member: { collection, key } }, { journey: "items", via: "row" }];
    return { entry: "items", scope: nested, members: ["x", "y"].slice(index).map((key) => ({ collection: "items", scope: nested, key })) };
  });
  const before = openConfiguration(model, { entry: "start" }, { arrivals: [{ entry: "rows", scope, members: rows }, ...items] });
  const evaluation = evaluate(model, before);
  const outcomes = evaluation.offered.map((candidate) => {
    if (candidate.limit) {
      assert.throws(() => perform(evaluation, candidate), /Collection arrival at items has no member/);
      return [candidate.arrivals![0]!.key, "absent"];
    }
    const after = perform(evaluation, candidate);
    const item = occurrenceIn(after, "items");
    const child = memberAt(after, item)!;
    const wrong = { ...after, journeys: new Map(after.journeys).set(item.id, { ...item, member: { ...item.member!, key: "different" } }) };
    assert.throws(() => verifyLifecycle({ model, before, candidate }, movementOf(model, candidate)!, wrong), /did not establish its authorized concrete member/);
    assert.equal(child.scope[1]!.member!.key, occurrenceIn(after, "rows").member!.key);
    return [child.scope[1]!.member!.key, child.key];
  });
  assert.deepEqual(outcomes, [["a", "x"], ["a", "y"], ["b", "y"], ["c", "absent"]]);
  assert.equal(evaluation.offers.size, outcomes.length);
});

test("an entry selection is offered wherever its State lies inside a member, at any depth, but not behind an invocation", () => {
  const offering = { open: { kind: "outgoing", entrySelector: "select" } } as const;
  const model = graphOf({
    list: { entries: { list: "row" }, composites: { row: ["card"] } },
    card: { entries: { card: "panel" }, composites: { panel: ["actions"] } },
    actions: { entries: { actions: "link" }, states: { link: { ...offering, ask: { kind: "invoking", toEntry: "dialog" } } } },
    dialog: { entries: { dialog: "asked" }, states: { asked: offering }, exits: ["answered"] },
    target: { entries: { target: "shown" }, states: { shown: {} } }
  }, { collections: { rows: { member: "row", memberTransitions: {} } }, selectors: { select: ["target"] } });
  const edge = model.entryTransitions.get("open")!;
  assert.deepEqual(edge.sources, ["link", "asked"]);
  const members = ["a", "b"].map((key) => ({ collection: "rows", scope: [{ journey: "list" }], key }));
  assert.deepEqual(entryPositions(model, { members }, edge), members.map(({ collection, key }) => (
    { scope: [{ journey: "list", member: { collection, key } }, { journey: "card", via: "row" }, { journey: "actions", via: "panel" }], vertex: "link" })));
});
