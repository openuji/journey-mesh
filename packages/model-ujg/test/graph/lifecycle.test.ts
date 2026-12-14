// What performing a movement does to the occurrences, when the Graph permits it, and what keeps it waiting. Expected
// outcomes are written out, never derived from the calculation.
import assert from "node:assert/strict";
import test from "node:test";

import type { GraphCandidate } from "../../src/graph/candidates.js";
import { invokingSource, type Configuration } from "../../src/graph/configuration.js";
import { observableLeaves, returnedInvocation } from "../../src/graph/invocation.js";
import { denialOf, evaluate, footprintOf, perform } from "../../src/graph/kernel.js";
import type { GraphModel } from "../../src/graph/model.js";
import { graphOf, named, occurrenceIn, offeredIn, outcome, reaching, standing, taking, type JourneySource } from "../support/graph.js";

const permitted = (model: GraphModel, configuration: Configuration) => named(evaluate(model, configuration).permitted);
const denied = (model: GraphModel, configuration: Configuration, edge: string) => denialOf(evaluate(model, configuration), offeredIn(model, configuration, edge));
const blocker = (model: GraphModel, configuration: Configuration) => evaluate(model, configuration).blocker?.description;
const observed = (configuration: Configuration) => observableLeaves(configuration).map((item) => item.vertex).sort();
/** The Journeys a movement along `edge` would change or leave. */
const written = (model: GraphModel, configuration: Configuration, edge: string) =>
  [...footprintOf(model, configuration, offeredIn(model, configuration, edge)).writes].map((id) => configuration.journeys.get(id)!.journey).sort();

/** A page of two children, one of which can hold a nested wizard. No edge has a Command: Graph movement needs none. */
const site = graphOf({
  site: { entries: { site: "page" }, composites: { page: ["header", "body"] }, states: { away: {} }, transitions: {
    close: { from: "page", to: "away" }, leave: { from: "page", fromExit: "done", to: "away" }, again: { from: "page", fromExit: "restart", to: "page", toEntry: "body-second" }
  } },
  header: {
    entries: { header: "home" }, transitions: { open: { from: "home", to: "menu" } },
    states: { home: { help: { kind: "composition", toEntry: "body-help" }, stay: { kind: "composition", toEntry: "body-main" }, guide: { kind: "composition", toEntry: "body-wizard" } }, menu: {} }
  },
  body: {
    entries: { "body-main": "main", "body-second": "second", "body-help": "manual", "body-wizard": "wizard" }, defaultEntry: "body-main",
    states: { main: {}, second: {}, manual: {} }, composites: { wizard: ["steps"] }, exits: ["done", "restart"],
    transitions: { finish: { from: "main", to: "done" }, retry: { from: "manual", to: "restart" }, "wizard-done": { from: "wizard", fromExit: "stepped", to: "done" } }
  },
  steps: { entries: { steps: "step" }, states: { step: {} }, exits: ["stepped"], transitions: { step: { from: "step", to: "stepped" } } }
});
const page = reaching(site, "site");

test("entering another vertex replaces the source's stay and leaves every other occurrence as it was", () => {
  const menu = taking(site, page, "open");
  assert.deepEqual([outcome(page, menu), standing(menu)], [{ site: "kept", header: "entered a vertex", body: "kept" }, ["body at main", "header at menu", "site at page"]]);
  assert.deepEqual(outcome(page, taking(site, page, "close")), { site: "entered a vertex", header: "gone", body: "gone" });
});

test("a child that exits leaves its siblings; its continuation is required, and leaves the whole CompositeState", () => {
  const finished = taking(site, page, "finish");
  assert.deepEqual([outcome(page, finished), standing(finished)], [{ site: "kept", header: "kept", body: "entered a vertex" }, ["body at done, exited", "header at home", "site at page"]]);
  assert.deepEqual([permitted(site, finished), blocker(site, finished)], [["leave"], "the required exit continuation leave"]);
  const left = taking(site, finished, "leave");
  assert.deepEqual([standing(left), left.composites.size, blocker(site, left)], [["site at away"], 0, undefined]);
});

test("a pending required continuation precedes every other movement, which stays offered", () => {
  const finished = taking(site, page, "finish");
  const open = offeredIn(site, finished, "open");
  assert.deepEqual([open.limit, denied(site, finished, "open")!.kind], [undefined, "required"]);
  assert.throws(() => perform(evaluate(site, finished), open), /^Error: Candidate open at o\d+ is not permitted while the required exit continuation leave is pending$/);
});

test("a continuation back into the same CompositeState renews every child, at the entry it selects", () => {
  const helped = taking(site, page, "help");
  const again = taking(site, helped, "retry", "again");
  assert.deepEqual([outcome(helped, again), standing(again)], [{ site: "entered a vertex", header: "gone", body: "gone" }, ["body at second", "header at home", "site at page"]]);
});

test("nested continuations are taken one scope at a time, innermost first", () => {
  const walked = ["step", "wizard-done", "leave"].reduce((path, edge) => [...path, taking(site, path.at(-1)!, edge)], [taking(site, page, "guide")]);
  assert.deepEqual(walked.map((item) => [standing(item), permitted(site, item)]), [
    [["body at wizard", "header at home", "site at page", "steps at step"], ["close", "guide", "help", "open", "stay", "step"]],
    [["body at wizard", "header at home", "site at page", "steps at stepped, exited"], ["wizard-done"]],
    [["body at done, exited", "header at home", "site at page"], ["leave"]],
    [["site at away"], []]
  ]);
});

test("selecting moves the sibling only, and keeps it where it already stands at the selected vertex", () => {
  assert.deepEqual(outcome(page, taking(site, page, "help")), { site: "kept", header: "kept", body: "entered a vertex" });
  assert.deepEqual(outcome(page, taking(site, page, "stay")), { site: "kept", header: "kept", body: "kept" });
});

/** A page whose body can invoke a dialog, which can invoke another and depart; its footer can exit, or depart itself. */
const invoking: Readonly<Record<string, JourneySource>> = {
  site: { entries: { site: "page" }, composites: { page: ["body", "footer"] }, states: { away: {} }, transitions: { close: { from: "page", to: "away" }, "footer-left": { from: "page", fromExit: "over", to: "away" } } },
  body: { entries: { body: "home" }, states: { home: { share: { kind: "invoking", toEntry: "dialog" } }, next: {} }, transitions: { onward: { from: "home", to: "next" } } },
  footer: {
    entries: { footer: "links" }, states: { links: { hijack: { kind: "composition", toEntry: "body" }, home: { kind: "outgoing", toEntry: "site" }, elsewhere: { kind: "outgoing", toEntry: "other" } }, more: {} }, exits: ["over"],
    transitions: { expand: { from: "links", to: "more" }, end: { from: "links", to: "over" } }
  },
  dialog: { entries: { dialog: "question" }, states: { question: { confirm: { kind: "invoking", toEntry: "nested" }, escape: { kind: "outgoing", toEntry: "other" } }, details: {} }, exits: ["closed"], transitions: { answer: { from: "question", to: "closed" }, explain: { from: "question", to: "details" } } },
  nested: { entries: { nested: "sure" }, states: { sure: { flee: { kind: "outgoing", toEntry: "other" } } }, exits: ["confirmed"], transitions: { yes: { from: "sure", to: "confirmed" } } },
  other: { entries: { other: "landing" }, states: { landing: {} } }
};
const shop = graphOf(invoking);
const browsing = reaching(shop, "site"), sharing = taking(shop, browsing, "share");

test("suspending keeps every occurrence and adds the invoked Journey; its source stay is held and not observed", () => {
  assert.deepEqual([outcome(browsing, sharing), standing(sharing)], [{ site: "kept", body: "kept", footer: "kept" }, ["body at home", "dialog at question", "footer at links", "site at page"]]);
  assert.equal(invokingSource(sharing, occurrenceIn(sharing, "dialog"))!.journey, "body");
  assert.deepEqual([observed(browsing), observed(sharing)], [["home", "links"], ["links", "question"]]);
  assert.deepEqual([permitted(shop, sharing), blocker(shop, sharing)], [["end", "expand", "answer", "confirm", "escape", "explain"], `invocation share (${occurrenceIn(sharing, "dialog").id})`]);
});

test("the invoked Journey returns by its own exit: it is gone, and its source resumes the stay it suspended", () => {
  const back = taking(shop, sharing, "answer");
  assert.deepEqual([outcome(sharing, back), observed(back), blocker(shop, back)], [{ site: "kept", body: "kept", footer: "kept", dialog: "gone" }, ["home", "links"], undefined]);
  assert.equal(occurrenceIn(taking(shop, sharing, "explain"), "dialog").invokedFrom?.edge, "share");
});

test("a return is recorded only for the Transition the invoked Journey took from where it stood to its own exit", () => {
  const back = taking(shop, sharing, "answer"), answer = offeredIn(shop, sharing, "answer"), dialog = occurrenceIn(sharing, "dialog");
  assert.deepEqual(returnedInvocation(shop, answer, sharing, back), { edge: "share", source: dialog.invokedFrom!.source, exit: "closed" });
  const elsewhere = { ...sharing, journeys: new Map([...sharing.journeys, [dialog.id, { ...dialog, vertex: "home" }]]) };
  const misstated = [[{ ...answer, edge: "close" }, sharing], [{ ...answer, target: "home" }, sharing], [{ ...answer, source: dialog.invokedFrom!.source }, sharing], [answer, elsewhere]] as const;
  for (const [candidate, before] of misstated) assert.equal(returnedInvocation(shop, candidate, before, back), undefined);
});

test("an active invocation denies the movements of every CompositeState it retains, but is no limit of them", () => {
  assert.equal(offeredIn(shop, sharing, "close").limit, undefined);
  assert.equal(denied(shop, sharing, "close")!.kind, "constraint");
  assert.throws(() => taking(shop, sharing, "close"), /^Error: Candidate close at o\d+ is not permitted while invocation share \(o\d+\) is active$/);
  // Neither does a continuation pending there precede anything, until the invocation releases it.
  const ended = taking(shop, sharing, "end");
  assert.deepEqual([permitted(shop, ended), denied(shop, ended, "footer-left")!.kind], [["answer", "confirm", "escape", "explain"], "constraint"]);
  assert.deepEqual(permitted(shop, taking(shop, ended, "answer")), ["footer-left"]);
});

test("a movement that would leave a suspended source is withheld, with the limit that says why", () => {
  const source = occurrenceIn(sharing, "body").id;
  for (const edge of ["hijack", "elsewhere", "home"]) {
    const limit = `leaving suspended source ${source} while invocation share (${occurrenceIn(sharing, "dialog").id}) is active is not supported`;
    assert.deepEqual([offeredIn(shop, sharing, edge).limit, denied(shop, sharing, edge), permitted(shop, sharing).includes(edge)], [limit, { kind: "unsupported", reason: limit }, false]);
    assert.throws(() => taking(shop, sharing, edge), new RegExp(`^Error: Candidate ${edge} is not supported: leaving suspended source`));
  }
});

test("departing leaves the whole root scope, and cancels the invocations it leaves with everything around their sources", () => {
  assert.deepEqual(standing(taking(shop, browsing, "elsewhere")), ["other at landing"]);
  assert.deepEqual(written(shop, sharing, "escape"), ["body", "dialog", "footer", "site"]);
  const confirming = taking(shop, sharing, "confirm");
  for (const [before, edge] of [[sharing, "escape"], [confirming, "flee"]] as const) {
    const after = taking(shop, before, edge);
    assert.deepEqual([standing(after), [...after.journeys.keys()].filter((id) => before.journeys.has(id)), after.composites.size, blocker(shop, after)], [["other at landing"], [], 0, undefined]);
  }
});

test("departing to the root Journey it leaves re-enters it; a Journey that has an occurrence elsewhere is a limit", () => {
  const home = taking(shop, browsing, "home");
  assert.deepEqual([standing(home), [...home.journeys.keys()].filter((id) => browsing.journeys.has(id))], [standing(browsing), []]);
  const inner = graphOf({ site: { entries: { site: "page" }, composites: { page: ["body", "footer"] } }, body: { entries: { body: "home" }, states: { home: {} } }, footer: { entries: { footer: "links" }, states: { links: { alone: { kind: "outgoing", toEntry: "body" } } } } });
  const { limit } = offeredIn(inner, reaching(inner, "site"), "alone");
  assert.match(limit!, /^alone at o\d+: body already has occurrence o\d+; only a fresh root occurrence or re-entry of the departed root Journey is supported$/);
  assert.deepEqual(permitted(inner, reaching(inner, "site")), ["alone"], "what cannot be performed is still permitted: only leaving a suspended source withholds it");
});

test("continuations released at two sources at once have no defined order, and fail closed", () => {
  const panel = (name: string): JourneySource => ({ entries: { [name]: `${name}-frame` }, composites: { [`${name}-frame`]: [`${name}-body`, `${name}-side`] }, exits: [`${name}-left`], transitions: { [`leave-${name}`]: { from: `${name}-frame`, fromExit: `${name}-over`, to: `${name}-left` } } });
  const side = (name: string): JourneySource => ({ entries: { [`${name}-side`]: `${name}-open` }, states: { [`${name}-open`]: {} }, exits: [`${name}-over`], transitions: { [`end-${name}`]: { from: `${name}-open`, to: `${name}-over` } } });
  // An invocation from inside both frames retains the two, so the continuations that pend there meanwhile are released together.
  const nested = graphOf({
    outer: panel("outer"), "outer-side": side("outer"), "inner-side": side("inner"),
    "outer-body": { entries: { "outer-body": "inner-frame" }, composites: { "inner-frame": ["inner-body", "inner-side"] }, exits: ["inner-left"], transitions: { "leave-inner": { from: "inner-frame", fromExit: "inner-over", to: "inner-left" } } },
    "inner-body": { entries: { "inner-body": "text" }, states: { text: { ask: { kind: "invoking", toEntry: "dialog" } } } },
    dialog: { entries: { dialog: "question" }, states: { question: {} }, exits: ["closed"], transitions: { answer: { from: "question", to: "closed" } } }
  });
  const held = reaching(nested, "outer", "ask", "end-inner", "end-outer");
  assert.deepEqual([permitted(nested, held), denied(nested, held, "leave-inner")!.kind, denied(nested, held, "leave-outer")!.kind], [["answer"], "constraint", "constraint"]);
  const released = taking(nested, held, "answer");
  assert.throws(() => evaluate(nested, released), /^UjgCompileError: unsupported-feature: Required exit continuations are pending at several sources \(o\d+, o\d+\); they have no defined order$/);
});

test("a footprint reaches whatever the continuations of the reached exit could leave, in whichever order they are declared", () => {
  const mid = { settle: { from: "middle", fromExit: "done", to: "rest" }, rise: { from: "middle", fromExit: "done", to: "risen" } };
  for (const transitions of [mid, Object.fromEntries(Object.entries(mid).reverse())]) {
    const tower = graphOf({
      top: { entries: { top: "frame" }, composites: { frame: ["mid", "beside"] }, states: { end: {} }, transitions: { leave: { from: "frame", fromExit: "risen", to: "end" } } },
      beside: { entries: { beside: "idle" }, states: { idle: {} } },
      mid: { entries: { mid: "middle" }, composites: { middle: ["leaf"] }, states: { rest: {} }, exits: ["risen"], transitions },
      leaf: { entries: { leaf: "start" }, states: { start: {}, next: {} }, exits: ["done", "dropped"], transitions: { step: { from: "start", to: "next" }, finish: { from: "start", to: "done" }, drop: { from: "start", to: "dropped" } } }
    });
    const start = reaching(tower, "top");
    assert.deepEqual(["finish", "drop", "step"].map((edge) => written(tower, start, edge)), [["beside", "leaf", "mid", "top"], ["leaf"], ["leaf"]]);
  }
});

test("only a candidate's identity is taken from the caller, and what the configuration does not offer is refused", () => {
  const help = offeredIn(site, page, "help"), evaluation = evaluate(site, page);
  const { targetJourney, ...noTarget } = help;
  assert.deepEqual(written(site, page, "help"), ["body"]);
  const misinformed: Readonly<Record<string, GraphCandidate>> = {
    "the target occurrence omitted": noTarget,
    "the source named as the target occurrence": { ...help, targetJourney: help.source },
    "another vertex and entry": { ...help, target: "second", toEntry: "body-second" },
    "a limit it does not have": { ...help, limit: "claimed" }
  };
  for (const [name, candidate] of Object.entries(misinformed)) {
    assert.deepEqual([footprintOf(site, page, candidate), perform(evaluation, candidate)], [footprintOf(site, page, help), perform(evaluation, help)], name);
  }
  const alone = reaching(site, "header");
  const { limit: _limit, ...claimed } = offeredIn(site, alone, "help");
  assert.throws(() => perform(evaluate(site, alone), { ...claimed, targetJourney: targetJourney! }), /^Error: Candidate help is not supported: body is not a direct sibling of header in its CompositeState$/);
  // A stay that was left, and one that is suspended, offer nothing any more.
  for (const [model, now, gone] of [[site, taking(site, page, "open"), help], [shop, sharing, offeredIn(shop, browsing, "share")]] as const) {
    const notOffered = new RegExp(`^Error: Candidate ${gone.edge} is not offered by the current configuration$`);
    assert.throws(() => footprintOf(model, now, gone), notOffered);
    assert.throws(() => perform(evaluate(model, now), gone), notOffered);
    assert.equal(denialOf(evaluate(model, now), gone)!.kind, "not-offered");
  }
});
