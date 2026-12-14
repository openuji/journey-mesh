// The built-in Scenario resolver's walk: occurrence-once progression and round-robin scheduling, with every movement
// construct on equal terms. Each schedule is one realization; where the default cannot choose, a custom resolver can.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { compileUjgJourneyPlan, loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "../src/index.js";
import { compositeOccurrences, type Configuration, emptyConfiguration } from "../src/graph/configuration.js";
import { observableLeaves } from "../src/graph/invocation.js";
import { activateRoot, openConfiguration, replaceVertex } from "../src/graph/scope.js";
import { type Candidate, createKernel } from "../src/planner/kernel.js";
import { buildUjgModel } from "../src/versions/ed/build.js";
import type { UjgModel } from "../src/model/model.js";
import { occurrenceOnce } from "../src/planner/resolvers/scenario/progression.js";
import { walk as walkWith, type Walk, type WalkPolicies } from "../src/planner/resolvers/scenario/resolve.js";
import { roundRobin } from "../src/planner/resolvers/scenario/scheduling.js";
import { readUjgText } from "../src/text.js";
import { borders } from "./support/concrete.js";
import { graphOf, occurrenceIn } from "./support/graph.js";
import { modelWith } from "./support/model.js";
import { observable, readFixture, tester, withActor } from "./support/observable.js";
import { followEdges } from "./support/resolvers.js";

const semantics = new URL("./fixtures/ed/semantics/", import.meta.url);
const load = async (name: string) => buildUjgModel(await loadUjgDocumentGraph(new URL(name, semantics)));
const text = await readFile(new URL("schedule.yamlld", semantics), "utf8");
const model = await load("schedule.yamlld");
const moves = await load("moves.yamlld");
const progression = await load("progression.yamlld");
/** The default policies, bound as the Scenario resolver binds them. */
const defaults: WalkPolicies = { progression: occurrenceOnce, scheduling: roundRobin };
const walk = (on: UjgModel, configuration: Configuration, subject: string, maxMoves?: number) => walkWith(on, configuration, subject, defaults, maxMoves);
const unsupported = (run: () => unknown, message: RegExp) =>
  assert.throws(run, (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && message.test(error.message));

/** The page with each named child at the given entry, the others at their defaults. */
function page(on: UjgModel, entries: Record<string, string> = {}, root = "urn:e:site") {
  const { configuration, occurrence } = activateRoot(on.graph, emptyConfiguration, root);
  if (!Object.keys(entries).length) return { configuration, site: occurrence };
  return { configuration: replaceVertex(on.graph, configuration, occurrence, { vertex: "urn:s:page", selection: new Map(Object.entries(entries)) }), site: occurrence };
}
const occurrence = (configuration: Configuration, journey: string) => [...configuration.journeys.values()].find((item) => item.journey === journey)!;
const walkPage = (entries: Record<string, string>, on = model, maxMoves?: number) => {
  const { configuration, site } = page(on, entries);
  return walk(on, configuration, site, maxMoves);
};
const edges = (result: Walk) => result.moves.map((move) => move.candidate.edge);
const leaves = (configuration: Configuration) => observableLeaves(configuration).map((item) => item.vertex).sort();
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

test("a scheduling-dependent conflict: A first progresses to a scope-leaving exit while B still has selected work; B first is a legal order", async () => {
  const { configuration } = page(model, { "urn:j:a": "urn:e:a-pre" });
  const offered = createKernel(model).candidates(configuration);
  assert.equal(roundRobin(configuration, occurrenceOnce(configuration, offered, []).selected, [], createKernel(model).footprint)?.edge, "urn:t:a-pre");
  unsupported(() => walkPage({ "urn:j:a": "urn:e:a-pre" }), /Unresolved schedule: urn:t:a-leave at urn:j:a .* and urn:t:b1 at urn:j:b .*; a custom resolver can order them$/);
  const plan = await compileOrder({ "urn:j:a": "urn:e:a-pre" }, ["urn:t:b1", "urn:t:a-pre", "urn:t:a-leave", "urn:t:after-a"]);
  assert.deepEqual(await movements(Promise.resolve(plan)), ["urn:t:b1", "urn:t:a-pre", "urn:t:a-leave", "urn:t:after-a"]);
  assert.deepEqual(plan.source!.references!.scopeLeft, []);
});

test("a composition replacement competing with the target's own movement is an unresolved conflict; a legal order replays", async () => {
  unsupported(() => walkPage({ "urn:j:a": "urn:e:a-nav" }), /Unresolved schedule: urn:ct:to-b2 at urn:j:a .* and urn:t:b1 at urn:j:b/);
  const plan = await compileOrder({ "urn:j:a": "urn:e:a-nav" }, ["urn:t:b1", "urn:ct:to-b2", "urn:t:b-finish"]);
  assert.deepEqual(await movements(Promise.resolve(plan)), ["urn:t:b1", "urn:ct:to-b2", "urn:t:b-finish"]);
  const last = plan.operations.filter((operation) => operation.source!.references!.checkpoint === plan.operations.at(-1)!.source!.references!.checkpoint);
  assert.deepEqual(last.map((operation) => operation.kind === "state" && operation.state.id).sort(), ["urn:s:a-nav", "urn:s:c0"]);
});

test("sequential CompositionTransitions progress like any other movement; what decided occurrences still offer is recorded across the whole walk", async () => {
  const result = walkPage({}, progression);
  assert.deepEqual(edges(result), ["urn:ct:show-detail", "urn:ct:done"]);
  assert.deepEqual(leaves(result.configuration), ["urn:s:detail", "urn:s:l1"]);
  assert.equal(result.endpoint, "quiescent");
  // show-detail is left aside while l0 is current and gone when done replaces l0: it is recorded all the same.
  assert.deepEqual(result.omitted, [
    "urn:ct:show-detail at urn:j:site / urn:j:left: urn:s:l0 decided earlier in this Step", "urn:ct:done at urn:j:site / urn:j:right: urn:s:detail decided earlier in this Step"
  ]);
});

test("the same CompositionTransition offered by another State is a new decision: each vertex occurrence decides once", () => {
  const result = walkPage({ "urn:j:left": "urn:e:nav-a" }, progression);
  assert.deepEqual(edges(result), ["urn:ct:show-help", "urn:ct:help-done", "urn:ct:show-help"]);
  assert.deepEqual(result.moves.map((move) => move.before.journeys.get(move.candidate.source)!.vertex), ["urn:s:nav-a", "urn:s:help", "urn:s:nav-b"]);
  assert.equal(result.endpoint, "quiescent");
  assert.deepEqual(result.omitted, [
    "urn:ct:show-help at urn:j:site / urn:j:left: urn:s:nav-a decided earlier in this Step",
    "urn:ct:help-done at urn:j:site / urn:j:right: urn:s:help decided earlier in this Step",
    "urn:ct:show-help at urn:j:site / urn:j:left: urn:s:nav-b decided earlier in this Step"
  ]);
});

test("a CompositionTransition to the already-current entry is taken once and recorded; fresh identities are no new work", () => {
  const { configuration, site } = page(progression, { "urn:j:left": "urn:e:left-current" });
  const result = walk(progression, configuration, site);
  assert.deepEqual(edges(result), ["urn:ct:show-list"]);
  assert.deepEqual(occurrence(result.configuration, "urn:j:right"), occurrence(configuration, "urn:j:right"));
  assert.deepEqual(result.omitted, ["urn:ct:show-list at urn:j:site / urn:j:left: urn:s:l-current decided earlier in this Step"]);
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

test("a loop is a cycle the default fails, whatever moved in between; a custom resolver's revisit replays; an exhausted budget fails", async () => {
  unsupported(() => walkPage({ "urn:j:a": "urn:e:a-loop" }), /Cycle: urn:t:loop-back at urn:j:a \(o\d+\) returns to a resolution state this Step already had; a custom resolver can revisit intentionally$/);
  const revisit = ["urn:t:loop-there", "urn:t:loop-back", "urn:t:loop-there", "urn:t:b1"];
  assert.deepEqual(await movements(compileOrder({ "urn:j:a": "urn:e:a-loop" }, revisit)), revisit);
  unsupported(() => walkPage({}, model, 2), /Walk of urn:j:site exceeds 2 moves$/);
});

test("nested required continuations are taken in a chain before anything else", () => {
  const { configuration, occurrence: site } = activateRoot(moves.graph, emptyConfiguration, "urn:e:site");
  const wizard = replaceVertex(moves.graph, configuration, site, { vertex: "urn:s:page", selection: new Map([["urn:j:body", "urn:e:body-wizard"]]) });
  const result = walk(moves, wizard, occurrence(wizard, "urn:j:body").id);
  assert.deepEqual(edges(result), ["urn:t:step-done", "urn:t:wizard-done", "urn:t:leave-on-done"]);
  assert.deepEqual(result.moves.map((move) => move.required), [false, true, true]);
  assert.equal(result.endpoint, "exit");
  assert.deepEqual(leaves(result.configuration), ["urn:s:leave"]);
  unsupported(() => walk(moves, wizard, site), /Unresolved branch at urn:j:header \(o\d+\): urn:ct:help, urn:t:open-menu/);
});

test("occurrence-once: undecided occurrences with one candidate each are not a branch, two at one are; a retained decided one owes nothing", () => {
  const { configuration } = page(moves);
  const transitions = createKernel(moves).candidates(configuration).filter((item) => item.rule === "transition");
  assert.deepEqual(occurrenceOnce(configuration, transitions, []).selected.map((item) => item.edge).sort(), ["urn:t:close", "urn:t:finish", "urn:t:open-menu"]);
  const { configuration: choose } = page(moves, { "urn:j:body": "urn:e:body-choose" });
  const body = createKernel(moves).candidates(choose).filter((item) => item.source === occurrence(choose, "urn:j:body").id);
  unsupported(() => occurrenceOnce(choose, body, []), /Unresolved branch at urn:j:body \(o\d+\): urn:t:choose-a, urn:t:choose-b/);
  const start = page(progression).configuration;
  const showDetail = createKernel(progression).candidates(start).find((item) => item.edge === "urn:ct:show-detail")!;
  const after = createKernel(progression).apply(start, showDetail);
  const progress = occurrenceOnce(after, createKernel(progression).candidates(after), [{ candidate: showDetail, before: start, required: false }]);
  assert.deepEqual(progress.selected.map((item: Candidate) => item.edge), ["urn:ct:done"]);
  assert.deepEqual(progress.omitted, ["urn:ct:show-detail at urn:j:site / urn:j:left: urn:s:l0 decided earlier in this Step"]);
});

test("a cycle is a resolution state met again, scheduling included: after A moves to its own State, B still progresses", () => {
  // A's self-transition gives a configuration equal to the start but for fresh identities; round-robin now favours B.
  // With room for two moves the walk takes a-self and b1, then exceeds its budget: no cycle was reported after a-self.
  unsupported(() => walkPage({ "urn:j:a": "urn:e:a-self" }, model, 2), /Walk of urn:j:site exceeds 2 moves$/);
  // Once B owes nothing, A's next self-transition meets a state again (b1 current, A last to move).
  unsupported(() => walkPage({ "urn:j:a": "urn:e:a-self" }), /Cycle: urn:t:a-self at urn:j:a \(o\d+\) returns to a resolution state this Step already had/);
});

test("the same Journey invoked by another edge is another resolution state: returning to its State is no cycle", () => {
  const on = modelWith({ graph: graphOf({
    site: { entries: { site: "home" }, states: { home: { ask: { kind: "invoking", toEntry: "help" }, hint: { kind: "invoking", toEntry: "help" } } } },
    help: { entries: { help: "shown" }, states: { shown: { away: { kind: "outgoing", toEntry: "other" } } }, exits: ["closed"], transitions: { close: { from: "shown", to: "closed" } } },
    other: { entries: { other: "elsewhere" }, states: { elsewhere: {} } }
  }) });
  const start = openConfiguration(on.graph, { entry: "site" });
  const along = (...order: readonly string[]) => walkWith(on, start, occurrenceIn(start, "site").id, {
    progression: (_configuration, offered, history) => ({ selected: offered.filter((item) => item.edge === order[history.length]), omitted: [] }), scheduling: roundRobin
  });
  const result = along("ask", "close", "hint", "away");
  assert.deepEqual([edges(result), result.endpoint], [["ask", "close", "hint", "away"], "exit"]);
  unsupported(() => along("ask", "close", "ask", "away"), /Cycle: ask at site/);
});

test("a member objective is reached by the Step's own moves and within its budget, or fails saying which it was", () => {
  const on = modelWith({ graph: graphOf({
    app: { entries: { app: "frame" }, composites: { frame: ["files", "side"] } },
    files: { entries: { files: "row" }, states: { row: {} } },
    side: { entries: { side: "panel" }, composites: { panel: ["note"] } },
    note: { entries: { note: "text" }, states: { text: {} } }
  }, { collections: { rows: { member: "row", memberTransitions: { border: { kind: "adjacent", from: "row", to: "row" } } } } }),
  observability: { locators: new Map([["is-c", { id: "is-c", kind: "custom" as const }]]) } });
  const scope = [{ journey: "app" }, { journey: "files", via: "frame" }];
  const [a, b, c] = ["a", "b", "c"].map((key) => ({ collection: "rows", scope, key }));
  const resolving = (order: NonNullable<typeof a>[], subject: string, maxMoves?: number) => {
    const kernel = createKernel(on, {
      structure: { movements: borders("row", order, "border"), arrivals: [{ entry: "files", scope, members: [a!] }] },
      recognition: [{ collection: "rows", scope, members: [a!, b!, c!].map(({ key }) => ({ key, matches: { "is-c": key === "c" } })) }]
    });
    const start = kernel.open({ entry: "app" });
    return walkWith(on, start, compositeOccurrences(start, subject)[0]!.id, defaults, maxMoves, kernel, undefined, [{ id: "want-c", collection: "rows", locators: ["is-c"] }]);
  };
  const reached = resolving([a!, b!, c!], "frame", 2);
  assert.deepEqual([edges(reached), occurrenceIn(reached.configuration, "files").member], [["border", "border"], { collection: "rows", key: "c" }]);
  unsupported(() => resolving([a!, b!, c!], "frame", 1), /Unresolved member requirement want-c: the search for c stopped at its limit of depth$/);
  // Files is beside the panel: its member can be reached in the session, but not by this Step.
  unsupported(() => resolving([a!, b!, c!], "panel"), /Unreachable member requirement want-c: no authorized movement within the Step reaches c$/);
  // Every member the budget admits is seen: nothing was cut off, so this is no limit.
  unsupported(() => resolving([a!, b!], "frame", 1), /Unreachable member requirement want-c: no authorized movement within the Step reaches c$/);
});

test("a required continuation enters the one member the requirements ask for, and is refused when they leave none or several", () => {
  const on = modelWith({ graph: graphOf({
    app: { entries: { app: "frame" }, composites: { frame: ["list"] } },
    list: { entries: { list: "intro" }, states: { row: {} }, composites: { intro: ["form"] }, transitions: { next: { from: "intro", fromExit: "done", to: "row" } } },
    form: { entries: { form: "asked" }, states: { asked: {} }, exits: ["done"], transitions: { finish: { from: "asked", to: "done" } } }
  }, { collections: { rows: { member: "row", memberTransitions: {} } } }),
  observability: { locators: new Map([["wanted", { id: "wanted", kind: "custom" as const }]]) } });
  const scope = [{ journey: "app" }, { journey: "list", via: "frame" }];
  const rows = ["a", "b", "c"].map((key) => ({ collection: "rows", scope, key }));
  const entering = (...wanted: readonly string[]) => {
    const kernel = createKernel(on, {
      structure: { movements: [{ source: { scope, vertex: "intro" }, transition: "next", destinations: rows }] },
      recognition: [{ collection: "rows", scope, members: rows.map(({ key }) => ({ key, matches: { wanted: wanted.includes(key) } })) }]
    });
    const start = kernel.open({ entry: "app" });
    const { configuration } = walkWith(on, start, compositeOccurrences(start, "frame")[0]!.id, defaults, undefined, kernel, undefined, [{ id: "rows", collection: "rows", locators: ["wanted"] }]);
    return occurrenceIn(configuration, "list").member?.key;
  };
  assert.equal(entering("c"), "c");
  for (const wanted of [[], ["b", "c"]]) unsupported(() => entering(...wanted), /Unresolved required destination of next: concrete alternatives require further resolution/);
});

test("a required continuation is chosen by every member it enters, the only one of a nested collection included", () => {
  const on = modelWith({ graph: graphOf({
    app: { entries: { app: "frame" }, composites: { frame: ["list"] } },
    list: { entries: { list: "intro" }, composites: { intro: ["form"], row: ["card"] }, transitions: { next: { from: "intro", fromExit: "done", to: "row" } } },
    form: { entries: { form: "asked" }, states: { asked: {} }, exits: ["done"], transitions: { finish: { from: "asked", to: "done" } } },
    card: { entries: { card: "item" }, states: { item: {} } }
  }, { collections: { rows: { member: "row", memberTransitions: {} }, items: { member: "item", memberTransitions: {} } } }),
  observability: { locators: new Map([["wanted", { id: "wanted", kind: "custom" as const }]]) } });
  const scope = [{ journey: "app" }, { journey: "list", via: "frame" }];
  const rows = ["a", "b"].map((key) => ({ collection: "rows", scope, key }));
  const card = (row: string) => [scope[0]!, { ...scope[1]!, member: { collection: "rows", key: row } }, { journey: "card", via: "row" }];
  /** Each row has one item; the Step wants item y, and row b only where it `names` the rows too. */
  const entering = (items: Readonly<Record<string, string>>, ...names: readonly string[]) => {
    const recognizing = (collection: string, within: typeof scope, wanted: string, keys: readonly string[]) => ({ collection, scope: within, members: keys.map((key) => ({ key, matches: { wanted: key === wanted } })) });
    const kernel = createKernel(on, {
      structure: {
        movements: [{ source: { scope, vertex: "intro" }, transition: "next", destinations: rows }],
        arrivals: Object.entries(items).map(([row, key]) => ({ entry: "card", scope: card(row), members: [{ collection: "items", scope: card(row), key }] }))
      },
      recognition: [recognizing("rows", scope, "b", ["a", "b"]), ...["a", "b"].map((row) => recognizing("items", card(row), "y", ["x", "y"]))]
    });
    const start = kernel.open({ entry: "app" });
    const requirements = ["items", ...names].map((collection) => ({ id: collection, collection, locators: ["wanted"] }));
    const { configuration } = walkWith(on, start, compositeOccurrences(start, "frame")[0]!.id, defaults, undefined, kernel, undefined, requirements);
    return ["list", "card"].map((journey) => occurrenceIn(configuration, journey).member?.key);
  };
  assert.deepEqual(entering({ a: "x", b: "y" }), ["b", "y"]);
  assert.deepEqual(entering({ a: "x", b: "y" }, "rows"), ["b", "y"]);
  unsupported(() => entering({ a: "y", b: "x" }, "rows"), /Unresolved required destination of next: concrete alternatives require further resolution/);
});

test("the path to a member is taken whole, through a required continuation whose destinations are only on the way", () => {
  const on = modelWith({ graph: graphOf({
    app: { entries: { app: "frame" }, composites: { frame: ["list"] } },
    list: { entries: { list: "row" }, composites: { row: ["form"] } },
    form: { entries: { form: "asked" }, states: { asked: {} }, exits: ["done"], transitions: { finish: { from: "asked", to: "done" } } }
  }, { collections: { rows: { member: "row", memberTransitions: { next: { from: "row", fromExit: "done", to: "row" } } } } }),
  observability: { locators: new Map([["is-c", { id: "is-c", kind: "custom" as const }]]) } });
  const scope = [{ journey: "app" }, { journey: "list", via: "frame" }];
  const [a, b, c, d] = ["a", "b", "c", "d"].map((key) => ({ collection: "rows", scope, key }));
  const leading = (from: string, ...destinations: readonly (typeof a)[]) => ({ source: { scope, vertex: "row", member: from }, transition: "next", destinations: destinations.map((item) => item!) });
  const kernel = createKernel(on, {
    structure: { arrivals: [{ entry: "list", scope, members: [a!] }], movements: [leading("a", b, d), leading("b", c), leading("c"), leading("d")] },
    recognition: [{ collection: "rows", scope, members: [a!, b!, c!, d!].map(({ key }) => ({ key, matches: { "is-c": key === "c" } })) }]
  });
  const start = kernel.open({ entry: "app" });
  const result = walkWith(on, start, compositeOccurrences(start, "frame")[0]!.id, defaults, undefined, kernel, undefined, [{ id: "rows", collection: "rows", locators: ["is-c"] }]);
  assert.deepEqual(result.moves.slice(0, 4).map(({ candidate, required }) => [candidate.edge, candidate.targetMember?.key, required]), [["finish", undefined, false], ["next", "b", true], ["finish", undefined, false], ["next", "c", true]]);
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
  const adjacency = createKernel(moves).candidates(help.configuration).filter((item) => item.rule === "adjacent");
  assert.equal(occurrenceOnce(help.configuration, adjacency, []).selected[0]!.supported, false);
});
