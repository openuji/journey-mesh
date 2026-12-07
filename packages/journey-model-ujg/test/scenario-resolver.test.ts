// The built-in Scenario resolver's walk: edge-once progression and round-robin scheduling, with every movement
// construct on equal terms. Each schedule is one realization; where the default cannot choose, a custom resolver can.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { compileUjgJourneyPlan, loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "../src/index.js";
import { buildUjgModel } from "../src/model/build.js";
import type { UjgModel } from "../src/model/model.js";
import { edgeOnce, type TakenMove } from "../src/planner/resolvers/scenario/progression.js";
import { walk, type Walk } from "../src/planner/resolvers/scenario/resolve.js";
import type { Candidate } from "../src/semantics/candidates.js";
import { currentLeaves, emptyConfiguration, type Configuration } from "../src/semantics/configuration.js";
import { candidates } from "../src/semantics/kernel.js";
import { activateRoot, replaceVertex } from "../src/semantics/scope.js";
import { readUjgText } from "../src/text.js";
import { observable, readFixture, tester, withActor } from "./support/observable.js";
import { followEdges } from "./support/resolvers.js";

const semantics = new URL("./fixtures/ed/semantics/", import.meta.url);
const load = async (name: string) => buildUjgModel(await loadUjgDocumentGraph(new URL(name, semantics)));
const text = await readFile(new URL("schedule.yamlld", semantics), "utf8");
const model = await load("schedule.yamlld");
const moves = await load("moves.yamlld");
const progression = await load("progression.yamlld");
const unsupported = (run: () => unknown, message: RegExp) =>
  assert.throws(run, (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && message.test(error.message));

/** The page with each named child at the given entry, the others at their defaults. */
function page(on: UjgModel, entries: Record<string, string> = {}, root = "urn:e:site") {
  const { configuration, occurrence } = activateRoot(on, emptyConfiguration, root);
  if (!Object.keys(entries).length) return { configuration, site: occurrence };
  return { configuration: replaceVertex(on, configuration, occurrence, { vertex: "urn:s:page", selection: new Map(Object.entries(entries)) }), site: occurrence };
}
const occurrence = (configuration: Configuration, journey: string) => [...configuration.journeys.values()].find((item) => item.journey === journey)!;
const walkPage = (entries: Record<string, string>, on = model, maxMoves?: number) => {
  const { configuration, site } = page(on, entries);
  return walk(on, configuration, site, undefined, maxMoves);
};
const edges = (result: Walk) => result.moves.map((move) => move.candidate.edge);
const leaves = (configuration: Configuration) => currentLeaves(configuration).map((item) => item.vertex).sort();
const scheduleDocument = withActor(observable(readUjgText(text) as never), "urn:j:site");
/** A custom order through replay and lowering: the Graph permits it even where the default cannot choose it. */
const compileOrder = (entries: Record<string, string>, order: readonly string[]) =>
  compileUjgJourneyPlan(scheduleDocument as unknown as UjgDocument, followEdges({ entry: "urn:e:site", select: entries, session: tester }, order));
const movements = async (plan: ReturnType<typeof compileOrder>) => (await plan).operations.filter((operation) => operation.kind !== "state").map((operation) => operation.source!.references!.graphNodeId);

test("co-present children both progress, interleaved round-robin by Journey path, whatever the serialization", async () => {
  const result = walkPage({});
  assert.deepEqual(edges(result), ["urn:t:a1", "urn:t:b1", "urn:t:a2"]);
  assert.ok(result.moves.every((move) => !move.required));
  assert.equal(result.endpoint, "quiescent");
  assert.deepEqual(result.omitted, []);
  assert.deepEqual(leaves(result.configuration), ["urn:s:a2", "urn:s:b1", "urn:s:c0"]);
  const document = readUjgText(text) as UjgDocument & { nodes: Record<string, unknown>[] };
  document.nodes.reverse();
  for (const node of document.nodes) for (const state of (node.states as { subjourneys?: string[] }[] | undefined) ?? []) state.subjourneys?.reverse();
  const shuffled = buildUjgModel(await loadUjgDocumentGraph(document));
  assert.deepEqual(edges(walkPage({}, shuffled)), edges(result));
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.moves));
});

test("a local branch is ambiguous under the default; a custom resolver can take either alternative", async () => {
  unsupported(() => walkPage({ "urn:j:b": "urn:e:b-branch" }), /Unresolved branch at urn:j:b \(o\d+\): urn:t:by, urn:t:bz; a custom resolver can choose$/);
  assert.deepEqual(await movements(compileOrder({ "urn:j:b": "urn:e:b-branch" }, ["urn:t:bz", "urn:t:a1"])), ["urn:t:bz", "urn:t:a1"]);
});

test("a scope-leaving exit competing with sibling work is an unresolved conflict; progressing the sibling first is a legal order", async () => {
  unsupported(() => walkPage({ "urn:j:a": "urn:e:a-leave" }), /Unresolved schedule: urn:t:a-leave at urn:j:a .* and urn:t:b1 at urn:j:b .*; a custom resolver can order them$/);
  const plan = await compileOrder({ "urn:j:a": "urn:e:a-leave" }, ["urn:t:b1", "urn:t:a-leave", "urn:t:after-a"]);
  assert.deepEqual(await movements(Promise.resolve(plan)), ["urn:t:b1", "urn:t:a-leave", "urn:t:after-a"]);
  assert.deepEqual(plan.source!.references!.scopeLeft, []);
  const last = plan.operations.at(-1)!;
  assert.equal(last.kind === "state" && last.state.id, "urn:s:done");
});

test("a composition replacement competing with the target's own movement is an unresolved conflict; a legal order replays", async () => {
  unsupported(() => walkPage({ "urn:j:a": "urn:e:a-nav" }), /Unresolved schedule: urn:ct:to-b2 at urn:j:a .* and urn:t:b1 at urn:j:b/);
  const plan = await compileOrder({ "urn:j:a": "urn:e:a-nav" }, ["urn:t:b1", "urn:ct:to-b2", "urn:t:b-finish"]);
  assert.deepEqual(await movements(Promise.resolve(plan)), ["urn:t:b1", "urn:ct:to-b2", "urn:t:b-finish"]);
  const last = plan.operations.filter((operation) => operation.source!.references!.checkpoint === plan.operations.at(-1)!.source!.references!.checkpoint);
  assert.deepEqual(last.map((operation) => operation.kind === "state" && operation.state.id).sort(), ["urn:s:a-nav", "urn:s:c0"]);
});

test("sequential CompositionTransitions progress like any other movement; one still offered afterwards is recorded, not repeated", async () => {
  const result = walkPage({}, progression);
  assert.deepEqual(edges(result), ["urn:ct:show-detail", "urn:ct:done"]);
  assert.deepEqual(leaves(result.configuration), ["urn:s:detail", "urn:s:l1"]);
  assert.equal(result.endpoint, "quiescent");
  assert.deepEqual(result.omitted, ["urn:ct:done at urn:j:site / urn:j:right: taken earlier in this Step"]);
});

test("a CompositionTransition to the already-current entry is taken once and recorded; fresh identities are no new work", () => {
  const { configuration, site } = page(progression, { "urn:j:left": "urn:e:left-current" });
  const result = walk(progression, configuration, site);
  assert.deepEqual(edges(result), ["urn:ct:show-list"]);
  assert.deepEqual(occurrence(result.configuration, "urn:j:right"), occurrence(configuration, "urn:j:right"));
  assert.deepEqual(result.omitted, ["urn:ct:show-list at urn:j:site / urn:j:left: taken earlier in this Step"]);
});

test("a child exit without a continuation leaves its siblings progressing; it is no completion of the page", () => {
  const result = walkPage({ "urn:j:b": "urn:e:b2" });
  assert.deepEqual(edges(result), ["urn:t:a1", "urn:t:b-finish", "urn:t:a2"]);
  assert.equal(occurrence(result.configuration, "urn:j:b").status, "exited");
  assert.equal(occurrence(result.configuration, "urn:j:site").vertex, "urn:s:page");
  assert.equal(result.endpoint, "quiescent");
});

test("a walk stays inside its subject, and ends when the subject is left after the continuation it triggered", () => {
  const { configuration } = page(model, { "urn:j:a": "urn:e:a-leave" });
  const b = occurrence(configuration, "urn:j:b").id;
  const onlyB = walk(model, configuration, b);
  assert.deepEqual(edges(onlyB), ["urn:t:b1"]);
  assert.equal(occurrence(onlyB.configuration, "urn:j:a").vertex, "urn:s:a-leave");
  const a = occurrence(configuration, "urn:j:a").id;
  const leaving = walk(model, configuration, a);
  assert.deepEqual(edges(leaving), ["urn:t:a-leave", "urn:t:after-a"]);
  assert.equal(leaving.endpoint, "exit");
  assert.equal(leaving.configuration.journeys.has(a), false);
});

test("a loop ends once each of its edges is taken, recording what it leaves; an exhausted budget fails", () => {
  const looped = walkPage({ "urn:j:a": "urn:e:a-loop" });
  assert.deepEqual(edges(looped), ["urn:t:loop-there", "urn:t:b1", "urn:t:loop-back"]);
  assert.equal(looped.endpoint, "quiescent");
  assert.deepEqual(looped.omitted, ["urn:t:loop-there at urn:j:site / urn:j:a: taken earlier in this Step"]);
  unsupported(() => walkPage({}, model, 2), /Walk of urn:j:site exceeds 2 moves$/);
});

test("nested required continuations are taken in a chain before anything else", () => {
  const { configuration, occurrence: site } = activateRoot(moves, emptyConfiguration, "urn:e:site");
  const wizard = replaceVertex(moves, configuration, site, { vertex: "urn:s:page", selection: new Map([["urn:j:body", "urn:e:body-wizard"]]) });
  const result = walk(moves, wizard, occurrence(wizard, "urn:j:body").id);
  assert.deepEqual(edges(result), ["urn:t:step-done", "urn:t:wizard-done", "urn:t:leave-on-done"]);
  assert.deepEqual(result.moves.map((move) => move.required), [false, true, true]);
  assert.equal(result.endpoint, "exit");
  assert.deepEqual(leaves(result.configuration), ["urn:s:leave"]);
  unsupported(() => walk(moves, wizard, site), /Unresolved branch at urn:j:header \(o\d+\): urn:ct:help, urn:t:open-menu/);
});

test("edge-once: occurrences with one untaken candidate each are not a branch; two at one occurrence are, until one is taken", () => {
  const { configuration } = page(moves);
  const transitions = candidates(moves, configuration).filter((item) => item.rule === "transition");
  assert.deepEqual(edgeOnce(configuration, transitions, []).selected.map((item) => item.edge).sort(), ["urn:t:close", "urn:t:finish", "urn:t:open-menu"]);
  const { configuration: choose } = page(moves, { "urn:j:body": "urn:e:body-choose" });
  const body = candidates(moves, choose).filter((item) => item.source === occurrence(choose, "urn:j:body").id);
  unsupported(() => edgeOnce(choose, body, []), /Unresolved branch at urn:j:body \(o\d+\): urn:t:choose-a, urn:t:choose-b/);
  const taken: TakenMove[] = [{ candidate: body.find((item) => item.edge === "urn:t:choose-a")!, before: choose, required: false }];
  const progress = edgeOnce(choose, body, taken);
  assert.deepEqual(progress.selected.map((item: Candidate) => item.edge), ["urn:t:choose-b"]);
  assert.deepEqual(progress.omitted, ["urn:t:choose-a at urn:j:site / urn:j:body: taken earlier in this Step"]);
});

test("unsupported relevant work blocks or makes a branch; it is never quiescence", () => {
  const atBody = (entry: string) => {
    const { configuration } = page(moves, { "urn:j:body": entry });
    return { configuration, body: occurrence(configuration, "urn:j:body").id };
  };
  const second = atBody("urn:e:body-second");
  unsupported(() => walk(moves, second.configuration, second.body), /Blocked at urn:j:body \(o\d+\): urn:t:guarded: .*/);
  const help = atBody("urn:e:body-help");
  unsupported(() => walk(moves, help.configuration, help.body), /Unresolved branch at urn:j:body \(o\d+\): urn:t:adjacent, urn:t:retry/);
  const adjacency = candidates(moves, help.configuration).filter((item) => item.rule === "adjacent");
  unsupported(() => edgeOnce(help.configuration, adjacency, []), /Blocked at urn:j:body \(o\d+\): urn:t:adjacent: /);
});
