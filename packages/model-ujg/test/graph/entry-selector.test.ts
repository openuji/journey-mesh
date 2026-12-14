import assert from "node:assert/strict";
import test from "node:test";

import { concreteStructure } from "../../src/graph/concrete.js";
import { evaluate, perform } from "../../src/graph/kernel.js";
import { movementOf, unauthorized } from "../../src/graph/movement.js";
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
    assert.deepEqual(occurrenceIn(after, "root").member, row);
    assert.deepEqual(occurrenceIn(after, "child").member, candidate.arrivals![0]);
    assert.equal(occurrenceIn(after, "root").id, occurrenceIn(before, "root").id);
  }
});
