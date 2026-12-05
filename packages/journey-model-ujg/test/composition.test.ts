import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "../src/index.js";
import { buildUjgModel } from "../src/model/build.js";
import { schedule } from "../src/planner/schedule.js";
import { emptyConfiguration, type Configuration } from "../src/semantics/configuration.js";
import { candidates } from "../src/semantics/kernel.js";
import { activateRoot, exitJourney } from "../src/semantics/scope.js";
import { readUjgText } from "../src/text.js";

const fixture = new URL("./fixtures/ed/semantics/header.yamlld", import.meta.url);
const model = buildUjgModel(await loadUjgDocumentGraph(fixture));
const start = activateRoot(model, emptyConfiguration, "urn:entry:page").configuration;
const occurrence = (configuration: Configuration, journey: string) => [...configuration.journeys.values()].find((item) => item.journey === journey);
const header = occurrence(start, "urn:journey:header")!;
const choose = (...edges: string[]) => schedule(model, start, header.id, { choices: edges.map((edge) => ({ edge })) });
const unsupported = (run: () => unknown, message: RegExp) =>
  assert.throws(run, (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && message.test(error.message));

test("the sticky header selects a body category: source and destination Journeys stay, only the body vertex changes", () => {
  const result = choose("urn:ct:open-category");
  const after = result.configuration;
  assert.deepEqual(occurrence(after, "urn:journey:header"), header);
  const [body, bodyAfter] = [occurrence(start, "urn:journey:body")!, occurrence(after, "urn:journey:body")!];
  assert.equal(bodyAfter.id, body.id);
  assert.equal(bodyAfter.vertex, "urn:state:category");
  assert.equal(bodyAfter.entry, "urn:entry:category");
  assert.notEqual(bodyAfter.vertexOccurrence, body.vertexOccurrence);
  assert.equal(occurrence(after, "urn:journey:panel"), undefined);
  assert.deepEqual(occurrence(after, "urn:journey:footer"), occurrence(start, "urn:journey:footer"));
  assert.deepEqual(occurrence(after, "urn:journey:site"), occurrence(start, "urn:journey:site"));
  assert.equal(result.endpoint, "quiescent");
  assert.deepEqual(result.notSelected.map((item) => item.edge).sort(), ["urn:ct:open-category", "urn:ct:open-detail", "urn:ct:open-overview", "urn:ct:open-quietly"]);
});

test("selecting the already-current destination keeps it and its nested scopes; a later re-entry is fresh", () => {
  const kept = choose("urn:ct:open-overview").configuration;
  assert.deepEqual(occurrence(kept, "urn:journey:body"), occurrence(start, "urn:journey:body"));
  assert.deepEqual(occurrence(kept, "urn:journey:panel"), occurrence(start, "urn:journey:panel"));
  const back = choose("urn:ct:open-category", "urn:ct:open-overview").configuration;
  assert.equal(occurrence(back, "urn:journey:body")!.vertex, "urn:state:overview");
  assert.notEqual(occurrence(back, "urn:journey:panel")!.id, occurrence(start, "urn:journey:panel")!.id);
});

test("a destination composite activates new nested children and drops the old ones", () => {
  const after = choose("urn:ct:open-detail").configuration;
  assert.equal(occurrence(after, "urn:journey:panel"), undefined);
  const tabs = occurrence(after, "urn:journey:tabs")!;
  assert.equal(tabs.vertex, "urn:state:tab-1");
  assert.equal(after.composites.get(tabs.parentScope!)!.composite, "urn:state:detail");
});

test("a commandless, inactive-target or misplaced CompositionTransition is never performed", async () => {
  unsupported(() => choose("urn:ct:open-quietly"), /without a Command needs an execution instruction/);
  const exited = exitJourney(start, occurrence(start, "urn:journey:body")!.id, "urn:x:gone");
  const offered = candidates(model, exited).filter((item) => item.rule === "composition");
  assert.ok(offered.length === 4 && offered.every((item) => !item.supported && /not active/.test(item.reason!)));
  const source = await readFile(fixture, "utf8");
  const edit = (change: (states: { id: string; toEntryTransitions?: Record<string, unknown>[] }[]) => void) => {
    const copy = readUjgText(source) as UjgDocument & { nodes: Record<string, unknown>[] };
    change(copy.nodes.flatMap((node) => (node.states as never[] | undefined) ?? []));
    return loadUjgDocumentGraph(copy);
  };
  const invalid = (message: RegExp) => (error: unknown) => error instanceof UjgCompileError && error.code === "invalid-document" && message.test(error.message);
  await assert.rejects(edit((states) => { states.find((state) => state.id === "urn:state:header")!.toEntryTransitions![0].toEntry = "urn:entry:tabs"; }), invalid(/distinct direct child Journey of urn:state:page/));
  await assert.rejects(edit((states) => { states.find((state) => state.id === "urn:state:header")!.toEntryTransitions![0].toEntry = "urn:entry:page"; }), invalid(/distinct direct child Journey/));
});
