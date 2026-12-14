// What a configuration offers: every way the Graph declares out of a current vertex, and nothing else.
import assert from "node:assert/strict";
import test from "node:test";

import { evaluate } from "../../src/graph/kernel.js";
import { exitJourney, openConfiguration } from "../../src/graph/scope.js";
import { graphOf, named, occurrenceIn, offeredIn, reaching } from "../support/graph.js";

const opened = (model: ReturnType<typeof graphOf>, entry: string) => openConfiguration(model, { entry });
/** The edge, direction and target of everything offered at an entry. */
const ways = (model: ReturnType<typeof graphOf>, entry: string) =>
  evaluate(model, opened(model, entry)).offered.map(({ rule, edge, direction, target }) => [rule, edge, direction, target]);

test("a Transition is offered from its start only, an adjacency from either side in the direction it is crossed", () => {
  const row = graphOf({
    row: { entries: { first: "a", middle: "b", last: "c" }, states: { a: {}, b: {}, c: {} }, transitions: { go: { from: "a", to: "b" }, border: { kind: "adjacent", from: "b", to: "c" } } }
  });
  assert.deepEqual(ways(row, "first"), [["transition", "go", undefined, "b"]]);
  assert.deepEqual(ways(row, "middle"), [["adjacent", "border", "forward", "c"]]);
  assert.deepEqual(ways(row, "last"), [["adjacent", "border", "backward", "b"]]);
});

test("an exit continuation is offered, as required, once a child has reached the exit it names", () => {
  const wizard = graphOf({
    app: { entries: { app: "wizard" }, composites: { wizard: ["steps"] }, states: { saved: {}, dropped: {} }, transitions: {
      save: { from: "wizard", fromExit: "done", to: "saved" }, drop: { from: "wizard", fromExit: "cancelled", to: "dropped" }, leave: { from: "wizard", to: "dropped" }
    } },
    steps: { entries: { steps: "step" }, states: { step: {} }, exits: ["done", "cancelled"], transitions: { finish: { from: "step", to: "done" }, cancel: { from: "step", to: "cancelled" } } }
  });
  assert.deepEqual(named(evaluate(wizard, opened(wizard, "app")).offered), ["leave", "cancel", "finish"]);
  const finished = reaching(wizard, "app", "finish");
  assert.deepEqual(evaluate(wizard, finished).offered.map(({ edge, required, child }) => [edge, required, child]), [
    ["leave", false, undefined], ["save", true, occurrenceIn(finished, "steps").id]
  ]);
});

const navigation = {
  help: { kind: "composition", toEntry: "manual" }, ask: { kind: "invoking", toEntry: "dialog" }, quit: { kind: "outgoing", toEntry: "goodbye" }, pick: { kind: "outgoing", entrySelector: "any" }
} as const;
const desk = graphOf({
  desk: { entries: { desk: "frame" }, composites: { frame: ["tools", "content"] } },
  tools: { entries: { tools: "toolbar" }, states: { toolbar: navigation, idle: {} }, transitions: { rest: { from: "toolbar", to: "idle" } } },
  content: { entries: { text: "page", manual: "chapter" }, defaultEntry: "text", states: { page: {}, chapter: {} }, exits: ["closed"], transitions: { close: { from: "page", to: "closed" } } },
  dialog: { entries: { dialog: "question" }, states: { question: {} }, exits: ["answered"], transitions: { answer: { from: "question", to: "answered" } } },
  farewell: { entries: { goodbye: "bye" }, states: { bye: {} } }
});

test("entry transitions are offered by the current State that declares them, each towards the State of its entry", () => {
  const start = opened(desk, "desk");
  const { offered } = evaluate(desk, start);
  assert.deepEqual(offered.filter((item) => item.toEntry).map(({ rule, edge, target, targetJourney }) => [rule, edge, target, targetJourney]), [
    ["invocation", "ask", "question", undefined], ["composition", "help", "chapter", occurrenceIn(start, "content").id], ["entry-transition", "quit", "bye", undefined]
  ]);
  assert.deepEqual(named(evaluate(desk, reaching(desk, "desk", "rest")).offered), ["close"]);
});

test("what this implementation cannot perform stays offered, with the limit that says why", () => {
  const start = opened(desk, "desk");
  assert.match(offeredIn(desk, start, "pick").limit!, /^pick at o\d+: OutgoingTransition with EntrySelector is not supported$/);
  const closed = exitJourney(start, occurrenceIn(start, "content").id, "closed");
  assert.equal(offeredIn(desk, closed, "help").limit, "the target sibling content is not active");
  assert.equal(offeredIn(desk, opened(desk, "tools"), "help").limit, "content is not a direct sibling of tools in its CompositeState");

  const files = graphOf({ files: { entries: { files: "row" }, states: { row: {} } } }, {
    collections: { rows: { member: "row", memberTransitions: { next: { kind: "adjacent", from: "row", to: "row" } } } }
  });
  const [next] = evaluate(files, opened(files, "files")).offered;
  assert.deepEqual([next!.rule, next!.edge, next!.target, next!.limit], ["state-collection", "next", "row", "StateCollection rows execution is not implemented"]);
});

test("a suspended stay offers nothing, while the invoked Journey and the siblings around the source do", () => {
  const asking = reaching(desk, "desk", "ask");
  assert.deepEqual(evaluate(desk, asking).offered.map(({ edge, source }) => [edge, asking.journeys.get(source)!.journey]), [["close", "content"], ["answer", "dialog"]]);
});

test("candidates come in one stable, frozen order: by occurrence, then edge, then direction", () => {
  const ring = graphOf({
    ring: { entries: { ring: "pair" }, composites: { pair: ["left", "right"] } },
    left: { entries: { left: "b" }, states: { a: {}, b: {}, c: {} }, transitions: { z: { kind: "adjacent", from: "b", to: "c" }, m: { kind: "adjacent", from: "a", to: "b" }, a1: { from: "b", to: "a" } } },
    right: { entries: { right: "d" }, states: { d: {}, e: {} }, transitions: { a0: { from: "d", to: "e" } } }
  });
  const { offered } = evaluate(ring, opened(ring, "ring"));
  assert.deepEqual(named(offered), ["a1", "m", "z", "a0"]);
  assert.ok(Object.isFrozen(offered) && offered.every((item) => Object.isFrozen(item)));
});
