import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "../src/index.js";
import { buildUjgModel } from "../src/model/build.js";
import type { UjgModel } from "../src/model/model.js";
import { schedule, schedulePolicyId, type Schedule, type SchedulePolicy } from "../src/planner/schedule.js";
import { currentLeaves, emptyConfiguration, type Configuration } from "../src/semantics/configuration.js";
import { activateRoot, replaceVertex } from "../src/semantics/scope.js";
import { readUjgText } from "../src/text.js";

const fixture = new URL("./fixtures/ed/semantics/schedule.yamlld", import.meta.url);
const text = await readFile(fixture, "utf8");
const model = buildUjgModel(await loadUjgDocumentGraph(fixture));
const unsupported = (run: () => unknown, message: RegExp) =>
  assert.throws(run, (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && message.test(error.message));

/** The page with each named child at the given entry, the others at their defaults. */
function page(on: UjgModel, entries: Record<string, string> = {}) {
  const { configuration, occurrence } = activateRoot(on, emptyConfiguration, "urn:e:site");
  if (!Object.keys(entries).length) return { configuration, site: occurrence };
  return { configuration: replaceVertex(on, configuration, occurrence, { vertex: "urn:s:page", selection: new Map(Object.entries(entries)) }), site: occurrence };
}
const occurrence = (configuration: Configuration, journey: string) => [...configuration.journeys.values()].find((item) => item.journey === journey)!;
const walk = (entries: Record<string, string>, policy?: SchedulePolicy, on = model) => {
  const { configuration, site } = page(on, entries);
  return schedule(on, configuration, site, policy);
};
const edges = (result: Schedule) => result.moves.map((move) => move.candidate.edge);
const leaves = (configuration: Configuration) => currentLeaves(configuration).map((item) => item.vertex).sort();

test("co-present children both progress, interleaved round-robin by Journey path, whatever the serialization", async () => {
  const result = walk({});
  assert.equal(result.policy, schedulePolicyId);
  assert.deepEqual(edges(result), ["urn:t:a1", "urn:t:b1", "urn:t:a2"]);
  assert.deepEqual(result.moves.map((move) => move.reason), ["round-robin", "round-robin", "round-robin"]);
  assert.equal(result.endpoint, "quiescent");
  assert.deepEqual(leaves(result.configuration), ["urn:s:a2", "urn:s:b1", "urn:s:c0"]);
  const document = readUjgText(text) as UjgDocument & { nodes: Record<string, unknown>[] };
  document.nodes.reverse();
  for (const node of document.nodes) for (const state of (node.states as { subjourneys?: string[] }[] | undefined) ?? []) state.subjourneys?.reverse();
  const shuffled = buildUjgModel(await loadUjgDocumentGraph(document));
  assert.deepEqual(edges(walk({}, {}, shuffled)), edges(result));
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.moves));
});

test("a real local branch stays ambiguous until an execution choice selects it; a stale choice fails", () => {
  unsupported(() => walk({ "urn:j:b": "urn:e:b-branch" }), /Unresolved branch at urn:j:b .*urn:t:by, urn:t:bz/);
  const chosen = walk({ "urn:j:b": "urn:e:b-branch" }, { choices: [{ edge: "urn:t:bz" }] });
  assert.deepEqual(edges(chosen), ["urn:t:bz", "urn:t:a1", "urn:t:a2"]);
  assert.equal(chosen.moves[0].reason, "choice");
  unsupported(() => walk({}, { choices: [{ edge: "urn:t:bz" }] }), /urn:t:bz was not used/);
  unsupported(() => walk({}, { choices: [{ edge: "urn:t:nowhere" }] }), /urn:t:nowhere is not a Graph edge/);
  unsupported(() => walk({}, { choices: [{ edge: "urn:t:b1", journey: "urn:j:a" }] }), /urn:t:b1 was not used/);
});

test("an explicit order is honoured, or rejected when the Graph cannot follow it; it is never taken from arrays", () => {
  assert.deepEqual(edges(walk({}, { choices: [{ edge: "urn:t:b1" }, { edge: "urn:t:a1" }] })), ["urn:t:b1", "urn:t:a1", "urn:t:a2"]);
  unsupported(() => walk({}, { choices: [{ edge: "urn:t:a2" }, { edge: "urn:t:a1" }] }), /urn:t:a1 was not used/);
});

test("a scope-leaving exit competing with sibling work is a conflict; once chosen it removes siblings at once", () => {
  unsupported(() => walk({ "urn:j:a": "urn:e:a-leave" }), /Unresolved schedule: urn:t:a-leave at urn:j:a .* and urn:t:b1 at urn:j:b/);
  const chosen = walk({ "urn:j:a": "urn:e:a-leave" }, { choices: [{ edge: "urn:t:a-leave" }] });
  assert.deepEqual(edges(chosen), ["urn:t:a-leave", "urn:t:after-a"]);
  assert.deepEqual(chosen.moves.map((move) => move.reason), ["choice", "required"]);
  assert.deepEqual(leaves(chosen.configuration), ["urn:s:done"]);
  assert.equal(chosen.endpoint, "quiescent");
});

test("a composition replacement competing with the target's own movement is a conflict unless chosen in order", () => {
  unsupported(() => walk({ "urn:j:a": "urn:e:a-nav" }, { selectedEdges: new Set(["urn:ct:to-b2"]) }), /Unresolved schedule: urn:ct:to-b2 at urn:j:a .* and urn:t:b1 at urn:j:b/);
  const unchosen = walk({ "urn:j:a": "urn:e:a-nav" });
  assert.deepEqual(edges(unchosen), ["urn:t:b1"]);
  assert.deepEqual(unchosen.notSelected.map((item) => item.edge), ["urn:ct:to-b2"]);
  const chosen = walk({ "urn:j:a": "urn:e:a-nav" }, { choices: [{ edge: "urn:ct:to-b2" }] });
  assert.deepEqual(edges(chosen), ["urn:ct:to-b2", "urn:t:b-finish"]);
  assert.deepEqual(chosen.moves[0].after.journeys.get(occurrence(chosen.configuration, "urn:j:b").id)!.vertex, "urn:s:b2");
  assert.deepEqual(leaves(chosen.configuration), ["urn:s:a-nav", "urn:s:c0"]);
});

test("a child exit without a continuation leaves its siblings progressing; it is no completion of the page", () => {
  const result = walk({ "urn:j:b": "urn:e:b2" });
  assert.deepEqual(edges(result), ["urn:t:a1", "urn:t:b-finish", "urn:t:a2"]);
  assert.equal(occurrence(result.configuration, "urn:j:b").status, "exited");
  assert.equal(occurrence(result.configuration, "urn:j:site").vertex, "urn:s:page");
  assert.equal(result.endpoint, "quiescent");
});

test("a walk stays inside its subject, and ends when the subject is left after the continuation it triggered", () => {
  const { configuration } = page(model, { "urn:j:a": "urn:e:a-leave" });
  const b = occurrence(configuration, "urn:j:b").id;
  const onlyB = schedule(model, configuration, b);
  assert.deepEqual(edges(onlyB), ["urn:t:b1"]);
  assert.equal(occurrence(onlyB.configuration, "urn:j:a").vertex, "urn:s:a-leave");
  const a = occurrence(configuration, "urn:j:a").id;
  const leaving = schedule(model, configuration, a);
  assert.deepEqual(edges(leaving), ["urn:t:a-leave", "urn:t:after-a"]);
  assert.equal(leaving.endpoint, "exit");
  assert.equal(leaving.configuration.journeys.has(a), false);
});

test("cycles and exhausted budgets fail instead of passing", () => {
  unsupported(() => walk({ "urn:j:a": "urn:e:a-loop" }), /No progress: urn:t:loop-back at urn:j:a .* repeats an earlier configuration/);
  unsupported(() => walk({}, { maxMoves: 2 }), /exceeds 2 moves/);
});

test("nested required continuations are taken in a chain before anything else", async () => {
  const moves = buildUjgModel(await loadUjgDocumentGraph(new URL("./fixtures/ed/semantics/moves.yamlld", import.meta.url)));
  const { configuration, occurrence: site } = activateRoot(moves, emptyConfiguration, "urn:e:site");
  const wizard = replaceVertex(moves, configuration, site, { vertex: "urn:s:page", selection: new Map([["urn:j:body", "urn:e:body-wizard"]]) });
  const body = occurrence(wizard, "urn:j:body").id;
  const result = schedule(moves, wizard, body);
  assert.deepEqual(edges(result), ["urn:t:step-done", "urn:t:wizard-done", "urn:t:leave-on-done"]);
  assert.deepEqual(result.moves.map((move) => move.reason), ["round-robin", "required", "required"]);
  assert.equal(result.endpoint, "exit");
  assert.deepEqual(leaves(result.configuration), ["urn:s:leave"]);
  unsupported(() => schedule(moves, wizard, site, { excludedRules: new Set(["composition"]) }), /Unresolved schedule: urn:t:close at urn:j:site .* and urn:t:step-done at urn:j:steps/);
});
