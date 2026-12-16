// The occurrences a vertex opens and a movement removes: child Journeys of a CompositeState, their entries, and identity.
import assert from "node:assert/strict";
import test from "node:test";

import { UjgCompileError } from "../../src/errors.js";
import { ancestry, type Configuration, currentLeaves, emptyConfiguration } from "../../src/graph/configuration.js";
import { activateRoot, childEntry, exitJourney, openConfiguration, removeJourney, replaceVertex, selectVertex } from "../../src/graph/scope.js";
import { graphOf, occurrenceIn } from "../support/graph.js";

const pages = graphOf({
  site: { entries: { site: "page" }, composites: { page: ["header", "body"], settings: ["header"] }, states: { left: {} } },
  header: { entries: { header: "header-home" }, states: { "header-home": {} } },
  body: { entries: { body: "overview", "body-detail": "detail" }, defaultEntry: "body", states: { overview: {} }, composites: { detail: ["panel"] }, exits: ["body-done"] },
  panel: { entries: { panel: "panel-open" }, states: { "panel-open": {} } },
  choices: { entries: { "choice-a": "a", "choice-b": "b" }, states: { a: {}, b: {} } }
}, { composites: { split: ["panel", "header"] } });

const { configuration: start, occurrence: root } = activateRoot(pages, emptyConfiguration, "site");
const enter = (configuration: Configuration, vertex: string, selection?: ReadonlyMap<string, string>) => replaceVertex(pages, configuration, root, { vertex, selection });
const detail = enter(start, "page", new Map([["body", "body-detail"]]));
const leaves = (configuration: Configuration) => currentLeaves(configuration, new Set()).map((item) => `${item.journey}@${item.vertex}`).sort();
const identities = (configuration: Configuration) => [...configuration.journeys.values()].flatMap((item) => [item.id, item.vertexOccurrence]);
const unsupported = (run: () => unknown, message: RegExp) =>
  assert.throws(run, (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && message.test(error.message));

test("activating a CompositeState activates every child at its own entry", () => {
  assert.deepEqual(leaves(start), ["body@overview", "header@header-home"]);
  const composite = start.composites.get(occurrenceIn(start, "site").vertexOccurrence)!;
  assert.deepEqual([composite.composite, composite.parentJourney, composite.children], ["page", root, [occurrenceIn(start, "body").id, occurrenceIn(start, "header").id]]);
  assert.equal(new Set(identities(start)).size, 6);
});

test("one child and several children use the same activation, and a reused Journey definition gets a fresh occurrence", () => {
  const settings = enter(start, "settings");
  assert.deepEqual(leaves(settings), ["header@header-home"]);
  assert.notEqual(occurrenceIn(settings, "header").id, occurrenceIn(start, "header").id);
});

test("a selected child entry applies to its owning child only; siblings start at their defaults", () => {
  assert.deepEqual(leaves(detail), ["header@header-home", "panel@panel-open"]);
  assert.deepEqual(ancestry(detail, occurrenceIn(detail, "panel").id).map((item) => item.journey), ["panel", "body", "site"]);
});

test("a CompositeState outside every Journey opens by itself, and nothing but an entry or such a CompositeState does", () => {
  const split = openConfiguration(pages, { entry: "split" });
  assert.deepEqual([leaves(split), [...split.composites.values()].map((item) => item.parentJourney)], [["header@header-home", "panel@panel-open"], [undefined]]);
  for (const entry of ["page", "overview", "missing"]) unsupported(() => openConfiguration(pages, { entry }), new RegExp(`${entry} is neither a JourneyEntry nor a CompositeState outside every Journey`));
});

test("replacing a vertex keeps the Journey occurrence and renews the vertex; selecting the current vertex keeps it", () => {
  assert.equal(selectVertex(pages, start, root, { vertex: "page" }), start);
  const renewed = enter(start, "page");
  const [before, after] = [start, renewed].map((configuration) => configuration.journeys.get(root)!);
  assert.notEqual(after!.vertexOccurrence, before!.vertexOccurrence);
  const old = new Set(start.composites.get(before!.vertexOccurrence)!.children);
  assert.ok(renewed.composites.get(after!.vertexOccurrence)!.children.every((child) => !old.has(child)));
  assert.ok(!renewed.composites.has(before!.vertexOccurrence));
});

test("leaving a CompositeState removes its whole subtree, nested scopes included", () => {
  const left = enter(detail, "left");
  assert.deepEqual([[...left.journeys.values()].map((item) => item.journey), left.composites.size], [["site"], 0]);
  assert.deepEqual(leaves(removeJourney(detail, occurrenceIn(detail, "body").id)), ["header@header-home"]);
});

test("a child reaching an exit is exited; its siblings stay active", () => {
  const exited = exitJourney(start, occurrenceIn(start, "body").id, "body-done");
  assert.deepEqual([occurrenceIn(exited, "body").status, leaves(exited)], ["exited", ["header@header-home"]]);
});

test("identities are never reused after removal", () => {
  const used = new Set(identities(start));
  const again = enter(enter(start, "left"), "page");
  const fresh = [...again.journeys.values()].filter((item) => item.id !== root).flatMap((item) => [item.id, item.vertexOccurrence]);
  assert.equal(fresh.length, 4);
  assert.ok(fresh.every((id) => !used.has(id)));
});

test("an unresolved child entry and recursive composition fail as unsupported", () => {
  unsupported(() => childEntry(pages, "choices"), /no entry is selected/);
  assert.equal(childEntry(pages, "choices", new Map([["choices", "choice-b"]])), "choice-b");
  assert.equal(childEntry(pages, "header"), "header");
  const looping = graphOf({ loop: { entries: { loop: "again" }, composites: { again: ["loop"] } } });
  unsupported(() => openConfiguration(looping, { entry: "loop" }), /Recursive CompositeState activation/);
});
