import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "../src/index.js";
import { buildUjgModel } from "../src/versions/ed/build.js";
import { ancestry, currentLeaves, emptyConfiguration, type Configuration } from "../src/semantics/configuration.js";
import { activateRoot, childEntry, exitJourney, removeJourney, replaceVertex, selectVertex } from "../src/semantics/scope.js";
import { readUjgText } from "../src/text.js";

const fixture = new URL("./fixtures/ed/semantics/page.yamlld", import.meta.url);
const model = buildUjgModel(await loadUjgDocumentGraph(fixture));
const leaves = (configuration: Configuration) => currentLeaves(configuration, new Set()).map((item) => `${item.journey}@${item.vertex}`).sort();
const occurrenceOf = (configuration: Configuration, journey: string) => [...configuration.journeys.values()].filter((item) => item.journey === journey);
const unsupported = (run: () => unknown, message: RegExp) =>
  assert.throws(run, (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && message.test(error.message));

test("activating a CompositeState activates every child at its own entry, independent of serialization", () => {
  const { configuration, occurrence } = activateRoot(model, emptyConfiguration, "urn:e:site");
  assert.deepEqual(leaves(configuration), ["urn:j:body@urn:s:overview", "urn:j:header@urn:s:header-home"]);
  const root = configuration.journeys.get(occurrence)!;
  const composite = configuration.composites.get(root.vertexOccurrence)!;
  assert.equal(composite.composite, "urn:s:page");
  assert.equal(composite.children.length, 2);
  assert.equal(new Set([...configuration.journeys.values()].flatMap((item) => [item.id, item.vertexOccurrence])).size, 6);
});

test("one child and several children use the same activation, and a reused Journey definition gets a fresh occurrence", () => {
  const { configuration, occurrence } = activateRoot(model, emptyConfiguration, "urn:e:site");
  const [pageHeader] = occurrenceOf(configuration, "urn:j:header");
  const settings = replaceVertex(model, configuration, occurrence, { vertex: "urn:s:settings" });
  const [settingsHeader] = occurrenceOf(settings, "urn:j:header");
  assert.deepEqual(leaves(settings), ["urn:j:header@urn:s:header-home"]);
  assert.notEqual(settingsHeader.id, pageHeader.id);
  assert.equal(occurrenceOf(settings, "urn:j:body").length, 0);
});

test("a selected child entry applies to its owning child only; siblings start at their defaults", () => {
  const { configuration, occurrence } = activateRoot(model, emptyConfiguration, "urn:e:site");
  const detail = replaceVertex(model, configuration, occurrence, { vertex: "urn:s:page", selection: new Map([["urn:j:body", "urn:e:body-detail"]]) });
  assert.deepEqual(leaves(detail), ["urn:j:header@urn:s:header-home", "urn:j:panel@urn:s:panel"]);
  const [panel] = occurrenceOf(detail, "urn:j:panel");
  assert.deepEqual(ancestry(detail, panel.id).map((item) => item.journey), ["urn:j:panel", "urn:j:body", "urn:j:site"]);
});

test("replacing a vertex keeps the Journey occurrence and renews the vertex; selecting the current vertex keeps it", () => {
  const { configuration, occurrence } = activateRoot(model, emptyConfiguration, "urn:e:site");
  const before = configuration.journeys.get(occurrence)!;
  const kept = selectVertex(model, configuration, occurrence, { vertex: "urn:s:page" });
  assert.equal(kept, configuration);
  const renewed = replaceVertex(model, configuration, occurrence, { vertex: "urn:s:page" });
  const after = renewed.journeys.get(occurrence)!;
  assert.equal(after.id, before.id);
  assert.notEqual(after.vertexOccurrence, before.vertexOccurrence);
  const oldChildren = new Set(configuration.composites.get(before.vertexOccurrence)!.children);
  assert.ok(renewed.composites.get(after.vertexOccurrence)!.children.every((child) => !oldChildren.has(child)));
  assert.ok(!renewed.composites.has(before.vertexOccurrence));
});

test("leaving a CompositeState removes its whole subtree, nested scopes included", () => {
  const { configuration, occurrence } = activateRoot(model, emptyConfiguration, "urn:e:site");
  const detail = replaceVertex(model, configuration, occurrence, { vertex: "urn:s:page", selection: new Map([["urn:j:body", "urn:e:body-detail"]]) });
  const left = replaceVertex(model, detail, occurrence, { vertex: "urn:s:leave" });
  assert.deepEqual([...left.journeys.values()].map((item) => item.journey), ["urn:j:site"]);
  assert.equal(left.composites.size, 0);
  const [body] = occurrenceOf(detail, "urn:j:body");
  const withoutBody = removeJourney(detail, body.id);
  assert.deepEqual(leaves(withoutBody), ["urn:j:header@urn:s:header-home"]);
});

test("a child reaching an exit is exited; its siblings stay active", () => {
  const { configuration } = activateRoot(model, emptyConfiguration, "urn:e:site");
  const [body] = occurrenceOf(configuration, "urn:j:body");
  const exited = exitJourney(configuration, body.id, "urn:x:body-done");
  assert.equal(exited.journeys.get(body.id)!.status, "exited");
  assert.deepEqual(leaves(exited), ["urn:j:header@urn:s:header-home"]);
});

test("identities are never reused after removal", () => {
  const { configuration, occurrence } = activateRoot(model, emptyConfiguration, "urn:e:site");
  const used = new Set([...configuration.journeys.values()].flatMap((item) => [item.id, item.vertexOccurrence]));
  const again = replaceVertex(model, replaceVertex(model, configuration, occurrence, { vertex: "urn:s:leave" }), occurrence, { vertex: "urn:s:page" });
  const fresh = [...again.journeys.values()].filter((item) => item.id !== occurrence).flatMap((item) => [item.id, item.vertexOccurrence]);
  assert.ok(fresh.every((id) => !used.has(id)));
});

test("an unresolved child entry and recursive composition fail as unsupported", async () => {
  unsupported(() => childEntry(model, "urn:j:choices"), /no entry is selected/);
  assert.equal(childEntry(model, "urn:j:choices", new Map([["urn:j:choices", "urn:e:choice-b"]])), "urn:e:choice-b");
  assert.equal(childEntry(model, "urn:j:header"), "urn:e:header");
  const document = readUjgText(await readFile(fixture, "utf8")) as UjgDocument & { nodes: Record<string, unknown>[] };
  const panel = document.nodes.find((item) => item.id === "urn:j:panel")!;
  panel.states = [{ id: "urn:s:panel", type: "CompositeState", label: "Loop", subjourneys: ["urn:j:panel"] }];
  const looping = buildUjgModel(await loadUjgDocumentGraph(document));
  unsupported(() => replaceVertex(looping, activateRoot(looping, emptyConfiguration, "urn:e:site").configuration, "o1", { vertex: "urn:s:page", selection: new Map([["urn:j:body", "urn:e:body-detail"]]) }), /Recursive CompositeState activation/);
});
