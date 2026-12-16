// The built-in Scenario selector: explicit semantic selection, required exit continuations, member objectives, and
// fail-closed ambiguity without automatic progression (`occurrenceOnce`), scheduling (`roundRobin`) or cycle hashing.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { compileUjgJourneyPlan, loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "../src/index.js";
import { compositeOccurrences, type Configuration, emptyConfiguration } from "../src/graph/configuration.js";
import { observableLeaves } from "../src/graph/invocation.js";
import { activateRoot, openConfiguration, replaceVertex } from "../src/graph/scope.js";
import { createKernel } from "../src/planner/kernel.js";
import { currentRequirements, memberPath } from "../src/planner/members.js";
import type { SelectionItem } from "../src/planner/resolvers/scenario/options.js";
import { buildUjgModel } from "../src/versions/ed/build.js";
import type { UjgModel } from "../src/model/model.js";
import { readUjgText } from "../src/text.js";
import { borders } from "./support/concrete.js";
import { graphOf, occurrenceIn } from "./support/graph.js";
import { modelWith } from "./support/model.js";
import { observable, tester, withActor } from "./support/observable.js";
import { walkSubject, type WalkedSubject } from "./support/resolution.js";
import { followEdges } from "./support/resolvers.js";

const semantics = new URL("./fixtures/ed/semantics/", import.meta.url);
const load = async (name: string) => buildUjgModel(await loadUjgDocumentGraph(new URL(name, semantics)));
const text = await readFile(new URL("schedule.yamlld", semantics), "utf8");
const model = await load("schedule.yamlld");
const moves = await load("moves.yamlld");
const progression = await load("progression.yamlld");
const unsupported = (run: () => unknown, message: RegExp) =>
  assert.throws(run, (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && message.test(error.message));

function page(on: UjgModel, entries: Record<string, string> = {}, root = "urn:e:site") {
  const { configuration, occurrence } = activateRoot(on.graph, emptyConfiguration, root);
  if (!Object.keys(entries).length) return { configuration, site: occurrence };
  return { configuration: replaceVertex(on.graph, configuration, occurrence, { vertex: "urn:s:page", selection: new Map(Object.entries(entries)) }), site: occurrence };
}
const occurrence = (configuration: Configuration, journey: string) => [...configuration.journeys.values()].find((item) => item.journey === journey)!;
const walkPage = (entries: Record<string, string>, select?: readonly SelectionItem[], on = model, maxMoves?: number) => {
  const { configuration, site } = page(on, entries);
  return walkSubject(on, configuration, site, { ...(select !== undefined ? { select } : {}), ...(maxMoves !== undefined ? { maxMoves } : {}) });
};
const transitions = (...ids: readonly string[]): readonly SelectionItem[] => ids.map((transition) => ({ transition }));
const edges = (result: WalkedSubject) => result.moves.map((move) => move.candidate.edge);
const leaves = (configuration: Configuration) => observableLeaves(configuration).map((item) => item.vertex).sort();
const scheduleDocument = withActor(observable(readUjgText(text) as never), "urn:j:site");
const compileOrder = (entries: Record<string, string>, order: readonly (string | Readonly<{ observe: string }>)[]) =>
  compileUjgJourneyPlan(scheduleDocument as unknown as UjgDocument, followEdges({ entry: "urn:e:site", select: entries, session: tester }, order));
const movements = async (plan: ReturnType<typeof compileOrder>) => (await plan).operations.filter((operation) => operation.kind !== "state").map((operation) => operation.source!.references!.graphNodeId);

test("co-present children do not auto-progress: omitting select fails closed; explicit select runs only what was chosen, invariant to serialization", async () => {
  unsupported(() => walkPage({}), /Ambiguous selection in urn:test:step: urn:t:a1, urn:t:b1/);
  const result = walkPage({}, [{ journey: "urn:j:a" }, { journey: "urn:j:a" }]);
  assert.deepEqual(edges(result), ["urn:t:a1", "urn:t:a2"]);
  assert.ok(result.moves.every((move) => !move.required));
  assert.equal(result.endpoint, "completed");
  assert.deepEqual(leaves(result.configuration), ["urn:s:a2", "urn:s:b0", "urn:s:c0"], "unselected sibling B stays untouched");
  const document = readUjgText(text) as UjgDocument & { nodes: Record<string, unknown>[] };
  document.nodes.reverse();
  for (const node of document.nodes) for (const state of (node.states as { subjourneys?: string[] }[] | undefined) ?? []) state.subjourneys?.reverse();
  const shuffled = buildUjgModel(await loadUjgDocumentGraph(document));
  assert.deepEqual(edges(walkPage({}, [{ journey: "urn:j:a" }, { journey: "urn:j:a" }], shuffled)), edges(result));
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.moves));
});

test("explicit selection resolves local branches, competing exits, and composition replacements without scheduling conflicts", async () => {
  assert.deepEqual(edges(walkPage({ "urn:j:b": "urn:e:b-branch" }, transitions("urn:t:bz", "urn:t:a1"))), ["urn:t:bz", "urn:t:a1"]);
  // Scope-leaving exit with unselected sibling B: B does not block or conflict, and required continuation runs automatically.
  const leaving = walkPage({ "urn:j:a": "urn:e:a-leave" }, transitions("urn:t:a-leave"));
  assert.deepEqual(edges(leaving), ["urn:t:a-leave", "urn:t:after-a"]);
  assert.equal(leaving.endpoint, "completed");
  // Ordering B before A-leave is also supported and leaves scopeLeft empty.
  const ordered = await compileOrder({ "urn:j:a": "urn:e:a-leave" }, ["urn:t:b1", "urn:t:a-leave", "urn:t:after-a"]);
  assert.deepEqual(await movements(Promise.resolve(ordered)), ["urn:t:b1", "urn:t:a-leave", "urn:t:after-a"]);
  assert.deepEqual(ordered.source!.references!.scopeLeft, []);
  // Composition replacement competing with target's movement works directly in either intended order.
  assert.deepEqual(edges(walkPage({ "urn:j:a": "urn:e:a-nav" }, transitions("urn:t:b1", "urn:ct:to-b2", "urn:t:b-finish"))), ["urn:t:b1", "urn:ct:to-b2", "urn:t:b-finish"]);
  // After urn:t:b-finish exits B, explicit observe confirms surviving siblings without automatic sibling dumps.
  const replaced = await compileOrder({ "urn:j:a": "urn:e:a-nav" }, ["urn:t:b1", "urn:ct:to-b2", "urn:t:b-finish", { observe: "urn:s:a-nav" }, { observe: "urn:s:c0" }]);
  assert.deepEqual(replaced.operations.slice(-2).map((operation) => operation.kind === "state" && operation.state.id), ["urn:s:a-nav", "urn:s:c0"]);
});

test("CompositionTransitions execute strictly as selected, including intentional repetition from a retained source", () => {
  const sequential = walkPage({}, transitions("urn:ct:show-detail", "urn:ct:done"), progression);
  assert.deepEqual(edges(sequential), ["urn:ct:show-detail", "urn:ct:done"]);
  assert.deepEqual(leaves(sequential.configuration), ["urn:s:detail", "urn:s:l1"]);
  assert.equal(sequential.endpoint, "completed");

  const repeated = walkPage({ "urn:j:left": "urn:e:nav-a" }, transitions("urn:ct:show-help", "urn:ct:help-done", "urn:ct:show-help"), progression);
  assert.deepEqual(edges(repeated), ["urn:ct:show-help", "urn:ct:help-done", "urn:ct:show-help"]);

  const { configuration, site } = page(progression, { "urn:j:left": "urn:e:left-current" });
  const sameEntry = walkSubject(progression, configuration, site, { select: transitions("urn:ct:show-list") });
  assert.deepEqual(edges(sameEntry), ["urn:ct:show-list"]);
  assert.deepEqual(occurrence(sameEntry.configuration, "urn:j:right"), occurrence(configuration, "urn:j:right"));
});

test("a child exit without a continuation leaves siblings intact and stops when selections finish", () => {
  const result = walkPage({ "urn:j:b": "urn:e:b2" }, transitions("urn:t:a1", "urn:t:b-finish", "urn:t:a2"));
  assert.deepEqual(edges(result), ["urn:t:a1", "urn:t:b-finish", "urn:t:a2"]);
  assert.equal(occurrence(result.configuration, "urn:j:b").status, "exited");
  assert.equal(occurrence(result.configuration, "urn:j:site").vertex, "urn:s:page");
  assert.equal(result.endpoint, "completed");
});

test("selection stays inside its subject, and ends when the subject is left after the continuation it triggered", () => {
  const { configuration } = page(model, { "urn:j:a": "urn:e:a-leave" });
  const onlyB = walkSubject(model, configuration, occurrence(configuration, "urn:j:b").id, { select: transitions("urn:t:b1") });
  assert.deepEqual(edges(onlyB), ["urn:t:b1"]);
  assert.equal(occurrence(onlyB.configuration, "urn:j:a").vertex, "urn:s:a-leave");
  const a = occurrence(configuration, "urn:j:a").id;
  const leaving = walkSubject(model, configuration, a, { select: transitions("urn:t:a-leave") });
  assert.deepEqual(edges(leaving), ["urn:t:a-leave", "urn:t:after-a"]);
  assert.equal(leaving.endpoint, "exit");
  assert.equal(leaving.configuration.journeys.has(a), false);
});

test("intentional loops and repeated invocations succeed under explicit selection; an unbounded run hits the step budget", () => {
  const revisit = ["urn:t:loop-there", "urn:t:loop-back", "urn:t:loop-there", "urn:t:b1"];
  assert.deepEqual(edges(walkPage({ "urn:j:a": "urn:e:a-loop" }, transitions(...revisit))), revisit);
  assert.deepEqual(edges(walkPage({ "urn:j:a": "urn:e:a-self" }, transitions("urn:t:a-self", "urn:t:b1", "urn:t:a-self"))), ["urn:t:a-self", "urn:t:b1", "urn:t:a-self"]);
  unsupported(() => walkPage({}, transitions("urn:t:a1", "urn:t:b1", "urn:t:a2"), model, 2), /exceeds 2 steps without completing/);

  const on = modelWith({ graph: graphOf({
    site: { entries: { site: "home" }, states: { home: { ask: { kind: "invoking", toEntry: "help" }, hint: { kind: "invoking", toEntry: "help" } } } },
    help: { entries: { help: "shown" }, states: { shown: { away: { kind: "outgoing", toEntry: "other" } } }, exits: ["closed"], transitions: { close: { from: "shown", to: "closed" } } },
    other: { entries: { other: "elsewhere" }, states: { elsewhere: {} } }
  }) });
  const start = openConfiguration(on.graph, { entry: "site" });
  const result = walkSubject(on, start, occurrenceIn(start, "site").id, { select: transitions("ask", "close", "ask", "close", "hint", "away") });
  assert.deepEqual([edges(result), result.endpoint], [["ask", "close", "ask", "close", "hint", "away"], "exit"]);
});

test("nested required continuations are taken in a chain automatically without consuming intentional selection", () => {
  const { configuration, occurrence: site } = activateRoot(moves.graph, emptyConfiguration, "urn:e:site");
  const wizard = replaceVertex(moves.graph, configuration, site, { vertex: "urn:s:page", selection: new Map([["urn:j:body", "urn:e:body-wizard"]]) });
  const result = walkSubject(moves, wizard, occurrence(wizard, "urn:j:body").id, { select: transitions("urn:t:step-done") });
  assert.deepEqual(edges(result), ["urn:t:step-done", "urn:t:wizard-done", "urn:t:leave-on-done"]);
  assert.deepEqual(result.moves.map((move) => move.required), [false, true, true]);
  assert.equal(result.endpoint, "exit");
  assert.deepEqual(leaves(result.configuration), ["urn:s:leave"]);
  unsupported(() => walkSubject(moves, wizard, site), /Ambiguous selection in urn:test:step:/);
});

test("a member objective is reached by the Step's own moves, stays within scope, and respects search limits", () => {
  const on = modelWith({ graph: graphOf({
    app: { entries: { app: "frame" }, composites: { frame: ["files", "side"] } },
    files: { entries: { files: "row" }, states: { row: {} } },
    side: { entries: { side: "panel" }, composites: { panel: ["note"] } },
    note: { entries: { note: "text" }, states: { text: {} } }
  }, { collections: { rows: { member: "row", memberTransitions: { border: { kind: "adjacent", from: "row", to: "row" } } } } }),
  observability: { locators: new Map([["is-c", { id: "is-c", kind: "custom" as const }]]) } });
  const scope = [{ journey: "app" }, { journey: "files", via: "frame" }];
  const [a, b, c] = ["a", "b", "c"].map((key) => ({ collection: "rows", scope, key }));
  const requirements = [{ id: "want-c", collection: "rows", locators: ["is-c"] }];
  const kernelFor = (order: NonNullable<typeof a>[]) => createKernel(on, {
    structure: { movements: borders("row", order, "border"), arrivals: [{ entry: "files", scope, members: [a!] }] },
    recognition: [{ collection: "rows", scope, complete: true, members: [a!, b!, c!].map(({ key }) => ({ key, matches: { "is-c": key === "c" } })) }]
  });
  const resolving = (order: NonNullable<typeof a>[], subject: string) => {
    const kernel = kernelFor(order);
    const start = kernel.open({ entry: "app" });
    return walkSubject(on, start, compositeOccurrences(start, subject)[0]!.id, { kernel, members: requirements, select: [] });
  };
  const reached = resolving([a!, b!, c!], "frame");
  assert.deepEqual([edges(reached), occurrenceIn(reached.configuration, "files").member], [["border", "border"], { collection: "rows", key: "c" }]);
  // Depth limit enforced by memberPath directly.
  const limitedKernel = kernelFor([a!, b!, c!]);
  const start = limitedKernel.open({ entry: "app" });
  const [pending] = currentRequirements(on, limitedKernel.representation.recognition, start, requirements);
  unsupported(() => memberPath({ configuration: start }, pending!, {
    within: "the Step", limits: { maxDepth: 1, maxConfigurations: 512 },
    moves: ({ configuration }) => limitedKernel.permittedMoves(configuration),
    take: ({ configuration }, move) => ({ configuration: limitedKernel.apply(configuration, move) })
  }), /Unresolved member requirement want-c: the search for c stopped at its limit of depth$/);
  // Files is beside the panel: unreachable within the panel Step.
  unsupported(() => resolving([a!, b!, c!], "panel"), /Unreachable member requirement want-c: no authorized movement within the Step reaches c$/);
  unsupported(() => resolving([a!, b!], "frame"), /Unreachable member requirement want-c: no authorized movement within the Step reaches c$/);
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
      recognition: [{ collection: "rows", scope, complete: true, members: rows.map(({ key }) => ({ key, matches: { wanted: wanted.includes(key) } })) }]
    });
    const start = kernel.open({ entry: "app" });
    const { configuration } = walkSubject(on, start, compositeOccurrences(start, "frame")[0]!.id, {
      kernel, members: [{ id: "rows", collection: "rows", locators: ["wanted"] }], select: transitions("finish")
    });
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
  const entering = (items: Readonly<Record<string, string>>, ...names: readonly string[]) => {
    const recognizing = (collection: string, within: typeof scope, wanted: string, keys: readonly string[]) => ({ collection, scope: within, complete: true, members: keys.map((key) => ({ key, matches: { wanted: key === wanted } })) });
    const kernel = createKernel(on, {
      structure: {
        movements: [{ source: { scope, vertex: "intro" }, transition: "next", destinations: rows }],
        arrivals: Object.entries(items).map(([row, key]) => ({ entry: "card", scope: card(row), members: [{ collection: "items", scope: card(row), key }] }))
      },
      recognition: [recognizing("rows", scope, "b", ["a", "b"]), ...["a", "b"].map((row) => recognizing("items", card(row), "y", ["x", "y"]))]
    });
    const start = kernel.open({ entry: "app" });
    const requirements = ["items", ...names].map((collection) => ({ id: collection, collection, locators: ["wanted"] }));
    const { configuration } = walkSubject(on, start, compositeOccurrences(start, "frame")[0]!.id, { kernel, members: requirements, select: transitions("finish") });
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
    recognition: [{ collection: "rows", scope, complete: true, members: [a!, b!, c!, d!].map(({ key }) => ({ key, matches: { "is-c": key === "c" } })) }]
  });
  const start = kernel.open({ entry: "app" });
  const result = walkSubject(on, start, compositeOccurrences(start, "frame")[0]!.id, { kernel, members: [{ id: "rows", collection: "rows", locators: ["is-c"] }], select: [] });
  assert.deepEqual(result.moves.map(({ candidate, required }) => [candidate.edge, candidate.targetMember?.key, required]), [["finish", undefined, false], ["next", "b", true], ["finish", undefined, false], ["next", "c", true]]);
});

test("unsupported selected work blocks, and unselected ambiguous branches fail when select is omitted", () => {
  const atBody = (entry: string) => {
    const { configuration } = page(moves, { "urn:j:body": entry });
    return { configuration, body: occurrence(configuration, "urn:j:body").id };
  };
  const second = atBody("urn:e:body-second");
  unsupported(() => walkSubject(moves, second.configuration, second.body), /Blocked at urn:j:body \(o\d+\): urn:t:guarded: .*/);
  const help = atBody("urn:e:body-help");
  unsupported(() => walkSubject(moves, help.configuration, help.body), /Ambiguous selection in urn:test:step: urn:t:adjacent, urn:t:retry/);
});
