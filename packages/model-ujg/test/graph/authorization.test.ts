// Graph authorization: a candidate's movement is performed only as the declared edge and the current configuration
// ground it. Every misstatement here is one the calculation is handed directly, whoever might have made it.
import assert from "node:assert/strict";
import test from "node:test";

import type { GraphCandidate } from "../../src/graph/candidates.js";
import type { Configuration } from "../../src/graph/configuration.js";
import { authorizedLifecycle } from "../../src/graph/kernel.js";
import type { GraphModel } from "../../src/graph/model.js";
import { movementOf, unauthorized, type Movement } from "../../src/graph/movement.js";
import { graphOf, occurrenceIn, offeredIn, reaching } from "../support/graph.js";

const desk = graphOf({
  site: { entries: { site: "page", late: "away" }, defaultEntry: "site", composites: { page: ["header", "body"] }, states: { away: {} }, transitions: {
    close: { from: "page", to: "away" }, back: { from: "away", to: "page", toEntry: "body-second" }, leave: { from: "page", fromExit: "done", to: "away" },
    into: { kind: "adjacent", from: "away", to: "page" }
  } },
  header: { entries: { header: "home" }, states: { home: { help: { kind: "composition", toEntry: "body-help" } }, menu: {} }, transitions: { open: { from: "home", to: "menu" } } },
  body: { entries: { "body-main": "main", "body-second": "second", "body-help": "manual" }, defaultEntry: "body-main", exits: ["done"], transitions: { finish: { from: "main", to: "done" } }, states: {
    main: { share: { kind: "invoking", toEntry: "dialog" } }, second: {}, manual: {}
  } },
  dialog: { entries: { dialog: "question", settings: "options" }, defaultEntry: "dialog", exits: ["closed"], transitions: { answer: { from: "question", to: "closed" } }, states: {
    question: { escape: { kind: "outgoing", toEntry: "elsewhere" } }, options: {}
  } },
  other: { entries: { elsewhere: "landing" }, states: { landing: {} } }
});
const stateAt = (model: GraphModel, before: Configuration, edge: string) => ({ model, before, candidate: offeredIn(model, before, edge) });

const page = reaching(desk, "site"), away = reaching(desk, "site", "close"), asking = reaching(desk, "site", "share");
const [site, header, body, dialog] = [occurrenceIn(page, "site").id, occurrenceIn(page, "header").id, occurrenceIn(page, "body").id, occurrenceIn(asking, "dialog").id];
const second = new Map([["body", "body-second"]]);

const misstated: Readonly<Record<string, readonly [Configuration, string, Movement]>> = {
  "entering a vertex other than the edge's target": [page, "open", { kind: "enter", occurrence: header, vertex: "home" }],
  "entering a JourneyExit instead of reaching it": [page, "finish", { kind: "enter", occurrence: body, vertex: "done" }],
  "exiting to a vertex that is not a JourneyExit": [page, "open", { kind: "exit", occurrence: header, exit: "menu" }],
  "selecting in the source instead of the sibling": [page, "help", { kind: "select", occurrence: header, vertex: "manual", entry: "body-help" }],
  "selecting the sibling through an entry the edge does not name": [page, "help", { kind: "select", occurrence: body, vertex: "second", entry: "body-second" }],
  "suspending through an entry the edge does not name": [page, "share", { kind: "suspend", occurrence: body, edge: "share", entry: "settings" }],
  "departing an unrelated occurrence": [asking, "escape", { kind: "depart", occurrence: header, entry: "elsewhere" }],
  "leaving a departure's declared destination open": [asking, "escape", { kind: "depart", occurrence: dialog }],
  "fabricating the completion of an invocation": [asking, "escape", { kind: "exit", occurrence: dialog, exit: "closed" }],
  "selecting a child entry on a Transition without toEntry": [page, "close", { kind: "enter", occurrence: site, vertex: "away", selection: second }],
  "selecting no child entry on a Transition with toEntry": [away, "back", { kind: "enter", occurrence: site, vertex: "page" }],
  "selecting a child entry across an adjacency into a CompositeState": [away, "into", { kind: "enter", occurrence: site, vertex: "page", selection: second }]
};

for (const [name, [before, edge, movement]] of Object.entries(misstated)) {
  test(`the Graph does not ground ${name}`, () => {
    const situation = stateAt(desk, before, edge);
    assert.equal(unauthorized(situation, movementOf(desk, situation.candidate)!), undefined);
    const defect = `${edge} at ${situation.candidate.source}: the Graph does not ground ${movement.kind} of ${movement.occurrence}`;
    assert.equal(unauthorized(situation, movement), defect);
    assert.throws(() => authorizedLifecycle(situation, movement), new Error(defect));
  });
}

test("stating no movement is a defect, unless the candidate has a limit that says why", () => {
  const situation = stateAt(desk, page, "open");
  assert.throws(() => authorizedLifecycle(situation, undefined), /open at o\d+: a candidate without a limit has no movement to perform/);
  const alone = stateAt(desk, reaching(desk, "header"), "help");
  assert.equal(movementOf(desk, alone.candidate), undefined);
  const { reads, writes, change } = authorizedLifecycle(alone, undefined);
  assert.deepEqual([[...reads], [...writes], change], [[alone.candidate.source], [], undefined]);
});

test("a movement is grounded only while its source holds that stay, and only by its own edge", () => {
  const refused = (before: Configuration, candidate: GraphCandidate) => unauthorized({ model: desk, before, candidate }, movementOf(desk, candidate)!);
  const open = offeredIn(desk, page, "open");
  assert.match(refused(away, open)!, /does not ground enter/, "the source is gone");
  assert.match(refused(reaching(desk, "site", "open"), open)!, /does not ground enter/, "the source has moved");
  assert.match(refused(reaching(desk, "site", "close", "back"), offeredIn(desk, page, "close"))!, /does not ground enter/, "the source has returned to the same vertex: another stay");
  const leave = offeredIn(desk, reaching(desk, "site", "finish"), "leave");
  assert.match(refused(page, leave)!, /does not ground enter/, "the child has not reached the exit");
  const { child: _child, ...unnamed } = leave;
  assert.match(refused(reaching(desk, "site", "finish"), unnamed)!, /does not ground enter/, "no child is named");
  assert.match(refused(asking, { ...offeredIn(desk, asking, "escape"), rule: "transition", target: "closed" })!, /does not ground exit/, "the edge does not lead there");
});
