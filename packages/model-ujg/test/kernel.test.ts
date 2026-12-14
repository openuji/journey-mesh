// The planning kernel: Graph movement with what guards each candidate and whether this binding can execute it. Support
// is added to what the Graph decides and never decides for it.
import assert from "node:assert/strict";
import test from "node:test";

import type { Configuration } from "../src/graph/configuration.js";
import { evaluate, perform } from "../src/graph/kernel.js";
import type { GraphModel } from "../src/graph/model.js";
import { openConfiguration } from "../src/graph/scope.js";
import { createKernel, type Candidate, type SemanticKernel } from "../src/planner/kernel.js";
import { modelOf } from "./support/documents.js";
import { graphOf, named, type JourneySource } from "./support/graph.js";
import { modelWith } from "./support/model.js";
import { readFixture, type JsonDocument } from "./support/observable.js";
import { byId } from "./support/records.js";

const command = "press";
const candidateOf = (kernel: SemanticKernel, configuration: Configuration, edge: string): Candidate => kernel.candidates(configuration).find((item) => item.edge === edge)!;
const support = (candidates: readonly Candidate[]) => candidates.map(({ edge, supported }) => `${edge}${supported ? "" : "!"}`);
const edges = (candidates: readonly Candidate[]) => candidates.map(({ edge }) => edge);

/** A page whose body can invoke a dialog. Beside it, a header offers one movement of each class with and without a Command. */
const journeys: Readonly<Record<string, JourneySource>> = {
  site: { entries: { site: "page" }, composites: { page: ["body", "header"] }, states: { away: {} }, transitions: { close: { from: "page", to: "away", command }, leave: { from: "page", fromExit: "done", to: "away" } } },
  body: { entries: { body: "home", "body-second": "second" }, defaultEntry: "body", states: { home: { share: { kind: "invoking", toEntry: "dialog", command } }, second: {} } },
  header: {
    entries: { header: "bar" }, exits: ["done"], transitions: { open: { from: "bar", to: "menu", command }, "open-silently": { from: "bar", to: "menu" }, finish: { from: "bar", to: "done", command } },
    states: { menu: {}, bar: {
      help: { kind: "composition", toEntry: "body-second", command }, "help-silently": { kind: "composition", toEntry: "body-second" },
      go: { kind: "outgoing", toEntry: "other", command }, "go-silently": { kind: "outgoing", toEntry: "other" },
      ask: { kind: "invoking", toEntry: "dialog", command }, "ask-silently": { kind: "invoking", toEntry: "dialog" }
    } }
  },
  dialog: { entries: { dialog: "question" }, states: { question: {} }, exits: ["closed"], transitions: { answer: { from: "question", to: "closed", command } } },
  other: { entries: { other: "landing" }, states: { landing: {} } }
};
const graph = graphOf(journeys);
const kernel = createKernel(modelWith({ graph }));
const page = kernel.open({ entry: "site" }), sharing = kernel.apply(page, candidateOf(kernel, page, "share"));

test("candidates are the Graph's, in its order, each with its guard, its sets and its support", () => {
  const guardedKernel = createKernel(modelWith({
    graph, condition: { guards: new Map([["open", "wanted"]]), conditionSets: byId({ id: "z", transitions: ["open", "finish"] }, { id: "a", transitions: ["open"] }) }
  }));
  const candidates = guardedKernel.candidates(page);
  assert.deepEqual(edges(candidates), named(evaluate(graph, page).offered));
  assert.deepEqual(candidates, guardedKernel.candidates(page));
  assert.ok(Object.isFrozen(candidates) && candidates.every((item) => Object.isFrozen(item)));
  const [open, finish, share] = ["open", "finish", "share"].map((edge) => candidateOf(guardedKernel, page, edge));
  assert.deepEqual([[open!.guard, open!.conditionSets], [finish!.guard, finish!.conditionSets], [share!.guard, share!.conditionSets]], [["wanted", ["a", "z"]], [undefined, ["z"]], [undefined, []]]);
});

test("one configuration has one evaluation, which answers every question about it; one opened again has its own", () => {
  const opened = kernel.open({ entry: "site" });
  const candidates = kernel.candidates(opened);
  assert.equal(kernel.candidates(opened), candidates);
  assert.ok(kernel.permittedMoves(opened).length > 0 && kernel.permittedMoves(opened).every((move) => candidates.includes(move)));
  assert.ok(candidates.includes(kernel.take(opened, candidateOf(kernel, opened, "open")).candidate));
  const again = kernel.open({ entry: "site" });
  assert.notEqual(kernel.candidates(again), candidates);
  assert.deepEqual(kernel.candidates(again), candidates);
});

test("a configuration is closed to writing once it is handed out or evaluated, and so is what its evaluation shares", () => {
  const opened = kernel.open({ entry: "site" }), moved = kernel.apply(opened, candidateOf(kernel, opened, "open"));
  // One a resolver puts together itself stays its own until the kernel is asked about it.
  const own: Configuration = { ...opened, journeys: new Map(opened.journeys), composites: new Map([...opened.composites].map(([id, item]) => [id, { ...item, children: [...item.children] }])) };
  (own.journeys as Map<string, unknown>).delete("nothing");
  const candidates = kernel.candidates(own);
  for (const configuration of [kernel.open({ entry: "site" }), opened, moved, own]) {
    const [id, stay] = [...configuration.journeys][0]!, [composite] = [...configuration.composites.values()];
    for (const occurrences of [configuration.journeys, configuration.composites] as unknown as readonly Map<string, unknown>[]) {
      for (const write of [() => occurrences.set(id, stay), () => occurrences.delete(id), () => occurrences.clear()]) assert.throws(write, /A configuration does not change/);
    }
    for (const write of [() => Object.assign(configuration, { next: 1 }), () => Object.assign(stay, { vertex: "away" }), () => (composite!.children as string[]).push("o9")]) assert.throws(write, TypeError);
  }
  assert.throws(() => Object.assign(candidates[0]!.from, { vertex: "away" }), TypeError);
  assert.throws(() => (candidates[0]!.from.scope as unknown[]).pop(), TypeError);
  (kernel.footprint(own, candidates[0]!).reads as Set<string>).clear();
  assert.ok(kernel.footprint(own, candidates[0]!).reads.size > 0);
});

test("a movement is verified every time it is performed, whatever was calculated for it before", () => {
  const opened = kernel.open({ entry: "site" }), open = candidateOf(kernel, opened, "open");
  const moved = kernel.apply(opened, open);
  assert.deepEqual(kernel.apply(opened, open), moved);
  const [body] = [...moved.journeys.values()].filter((item) => item.journey === "body");
  // Only a call past the closed Map can still alter the shared result.
  Map.prototype.set.call(moved.journeys, body!.id, { ...body, member: { collection: "rows", key: "a" } });
  assert.throws(() => kernel.apply(opened, open), /open: retained stay o\d+ changed its concrete member or scope/);
});

test("execution support is independent of structural permission", () => {
  assert.deepEqual(support(kernel.candidates(page)), ["close!", "share", "ask", "ask-silently!", "finish", "go", "go-silently!", "help", "help-silently!", "open", "open-silently!"]);
  const reasons = { "open-silently": [/^a movement without a Command/, "menu"], "help-silently": [/^a CompositionTransition without a Command/, "second"], "go-silently": [/an OutgoingTransition without a Command/, "landing"], "ask-silently": [/an InvokingTransition without a Command/, "question"] } as const;
  for (const [edge, [reason, target]] of Object.entries(reasons)) {
    const candidate = candidateOf(kernel, page, edge);
    assert.match(candidate.reason!, reason);
    assert.equal(candidate.resolvable, true);
    assert.ok([...kernel.apply(page, candidate).journeys.values()].some((occurrence) => occurrence.vertex === target));
  }
});

test("the other domains decide support where a Command does not: Effects, guards and materializations", () => {
  const asking = (declared: Omit<Parameters<typeof modelWith>[0], "graph">) => candidateOf(createKernel(modelWith({ graph, ...declared })), page, "ask").reason;
  assert.match(asking({ effect: { transitionEffects: new Map([["ask", "sent"]]) } })!, /InvokingTransition with Effect is not supported/);
  assert.match(asking({ condition: { guards: new Map([["ask", "wanted"]]) } })!, /needs Condition resolution/);

  const pages = graphOf({ pages: { entries: { first: "one", last: "two" }, states: { one: {}, two: {} }, transitions: { border: { kind: "adjacent", from: "one", to: "two" } } } });
  const crossing = createKernel(modelWith({
    graph: pages, operability: { materializations: byId({ id: "next", transition: "border", modality: "keyboard", steps: [], direction: "operability:forward" }) }
  }));
  assert.deepEqual(["first", "last"].map((entry) => support(crossing.candidates(crossing.open({ entry })))), [["border"], ["border!"]]);
});

test("an exit continuation runs without a Command, and is not supported with one", () => {
  assert.deepEqual(support(kernel.permittedMoves(kernel.apply(page, candidateOf(kernel, page, "finish")))), ["leave"]);
  const { site } = journeys;
  const pressed = createKernel(modelWith({ graph: graphOf({ ...journeys, site: { ...site!, transitions: { leave: { from: "page", fromExit: "done", to: "away", command } } } }) }));
  const finished = pressed.apply(page, candidateOf(pressed, page, "finish"));
  assert.equal(candidateOf(pressed, finished, "leave").reason, "an exit continuation with a Command is not supported");
});

test("what the Graph cannot perform is reported as that, also where execution would refuse it too", () => {
  const alone = kernel.open({ entry: "header" });
  const limit = "body is not a direct sibling of header in its CompositeState";
  assert.deepEqual(["help", "help-silently"].map((edge) => candidateOf(kernel, alone, edge).reason), [limit, limit]);
});

test("permission does not depend on support: a movement that would leave a suspended source is withheld with or without a Command", () => {
  // Beside the suspended body, only the silent Transition is both permitted and unsupported: it leaves no source.
  assert.deepEqual(support(kernel.permittedMoves(sharing)), ["ask", "ask-silently!", "finish", "open", "open-silently!", "answer"]);
  for (const edge of ["help", "help-silently", "go", "go-silently"]) {
    const candidate = candidateOf(kernel, sharing, edge);
    assert.match(candidate.reason!, /^leaving suspended source o\d+ while invocation share \(o\d+\) is active is not supported$/);
    assert.deepEqual(kernel.denialFor(sharing, candidate), { kind: "unsupported", reason: candidate.reason });
  }
});

test("structural denial prioritizes active invocations and required movements independently of execution support", () => {
  const { site } = journeys;
  const held = createKernel(modelWith({ graph: graphOf({ ...journeys, site: { ...site!, transitions: { ...site!.transitions, "close-silently": { from: "page", to: "away" } } } }) }));
  assert.equal(held.denialFor(sharing, candidateOf(held, sharing, "close-silently"))!.kind, "constraint");
  // The header has exited, so its continuation precedes what the body still offers.
  const finished = kernel.apply(page, candidateOf(kernel, page, "finish"));
  assert.equal(kernel.denialFor(finished, candidateOf(kernel, finished, "share"))!.kind, "required");
  const silent = createKernel(modelWith({ graph: graphOf({ ...journeys, body: { ...journeys.body!, states: { home: { share: { kind: "invoking", toEntry: "dialog" } }, second: {} } } }) }));
  assert.equal(silent.denialFor(finished, candidateOf(silent, finished, "share"))!.kind, "required");
  assert.equal(kernel.denialFor(finished, candidateOf(kernel, page, "finish"))!.kind, "not-offered");
});

test("what blocks an ending is the kernel's own candidate, or the invocation that has to complete", () => {
  const finished = kernel.apply(page, candidateOf(kernel, page, "finish"));
  const blocker = kernel.completionBlocker(finished);
  assert.deepEqual(blocker?.kind === "required" && blocker.candidate, candidateOf(kernel, finished, "leave"));
  assert.deepEqual([kernel.completionBlocker(sharing)?.kind, kernel.completionBlocker(page)], ["constraint", undefined]);
});

/** Everything the Graph says within a few movements of any entry: configurations, what each offers and permits. */
function graphResults(model: GraphModel) {
  const levels = [[...model.entries.keys()].map((entry) => evaluate(model, openConfiguration(model, { entry })))];
  for (let depth = 1; depth < 4; depth++) levels.push(levels.at(-1)!.flatMap((state) => state.permitted.filter((item) => item.limit === undefined).map((item) => evaluate(model, perform(state, item)))));
  return levels.flat().map(({ configuration, offered, permitted, blocker }) => ({ configuration, offered, permitted, blocker }));
}

const without = (document: JsonDocument, ...types: string[]): JsonDocument => ({ ...document, nodes: document.nodes.filter(({ type }) => !types.includes(type as string)) });

test("materializations, observation bindings and Scenarios change what a plan can do, and nothing the Graph says", async () => {
  const executable = new URL("./fixtures/ed/executable/", import.meta.url);
  const materializations = ["TransitionMaterialization", "MoveStep", "ActivationStep", "ShortcutStep"];
  for (const [name, crossed] of [["adjacent-pages.yamlld", "urn:adjacent:summary-delivery"], ["website.yamlld", undefined]] as const) {
    const document = await readFixture(new URL(name, executable));
    const authored = await modelOf(document);
    const changed = { materializations, bindings: ["ObservationBinding"], scenarios: ["Scenario", "Step"] };
    for (const [what, types] of Object.entries(changed)) {
      const model = await modelOf(without(document, ...types));
      assert.deepEqual(model.graph, authored.graph, `${name} without ${what}`);
      assert.deepEqual(graphResults(model.graph), graphResults(authored.graph), `${name} without ${what}`);
    }
    if (crossed === undefined) continue;
    const bare = await modelOf(without(document, ...materializations));
    assert.deepEqual([authored, bare].map((model) => {
      const planning = createKernel(model);
      return candidateOf(planning, planning.open({ entry: "urn:entry:app" }), crossed).supported;
    }), [true, false]);
  }
});
