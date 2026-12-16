// A required observation whose member is unknown: nothing may pass it or count it as made, and nothing is asked of a page
// that no observation, movement or requirement needs. A case marked `todo` states what resolution does not do yet; its
// mark says what happens today.
import assert from "node:assert/strict";
import test from "node:test";

import { candidateRef } from "../src/graph/candidates.js";
import { observableLeaves } from "../src/graph/invocation.js";
import { createKernel } from "../src/planner/kernel.js";
import { replay } from "../src/planner/replay.js";
import type { ConcreteFrontier, ProposedStep } from "../src/planner/resolver.js";
import { modelOf } from "./support/documents.js";
import { askedOf, exact, type Iteration } from "./support/files-page.js";
import { tester } from "./support/observable.js";
import { panelDocument, resolvePanel, type Panel } from "./support/panels.js";

/** What each resolution asked for, each one beginning with every step of the one before it, as a host requires. */
function acquired(stages: readonly Iteration[]) {
  for (const [index, { path }] of stages.slice(1).entries()) {
    assert.deepEqual(path.steps.slice(0, stages[index]!.path.steps.length), stages[index]!.path.steps);
  }
  return stages.map(({ path }) => path.frontier && askedOf(path.frontier));
}

/** One row behind `open`, and a region beside it that moves before the row is used. */
const overtaken: Panel = { behind: { list: [["row", "pick"], ["picked"]] }, beside: { side: [["idle", "go"], ["gone"]] } };

test("a check that waits for its member is not overtaken: what another region does comes after it",
  { todo: "the sibling movement is performed first, so the next resolution puts the row's check in front of it" }, async () => {
    assert.deepEqual(acquired(await resolvePanel(overtaken, ["open", "go", "pick"])), ["urn:col:rows", undefined]);
  });

test("a required observation that nothing else names is asked for, not refused",
  { todo: "refused as an unresolved member identity, with no frontier to acquire it" }, async () => {
    assert.deepEqual(acquired(await resolvePanel({ behind: { list: [["row"]] } }, ["open"])), ["urn:col:rows", undefined]);
    assert.deepEqual(acquired(await resolvePanel({ behind: { list: [["row"]] }, beside: overtaken.beside! }, ["open", "go"])), ["urn:col:rows", undefined]);
  });

test("a member that nothing needs is not asked for, however active its State is",
  { todo: "the stories are asked for first: refused under an explicit selection, diverging under the default one" }, async () => {
    const news: Panel = { behind: { list: [["row", "pick"], ["picked"]] }, beside: { news: [["story"]] } };
    for (const options of [["open", "pick"], {}]) assert.deepEqual(acquired(await resolvePanel(news, options)), ["urn:col:rows", undefined]);
  });

test("a member that an explicit selection asks for is acquired under a Scenario",
  { todo: "refused: the frontier is recomputed from the Step's requirements alone, without the selected locator" }, async () => {
    const select = [{ command: "urn:c:open" }, { member: { collection: "urn:col:rows", locator: "urn:locator:second-row" } }];
    const members = ["one", "two"].map((accessibleName, index) => ({ locator: { role: "listitem", accessibleName, features: exact }, matches: { "urn:locator:second-row": index === 1 } }));
    const rows = { complete: true, arrival: { intended: 1, focused: 1 }, members };
    assert.deepEqual(acquired(await resolvePanel({ behind: { list: [["row"]] } }, { select }, { "urn:col:rows": rows })), ["urn:col:rows", undefined]);
  });

test("the default selection asks for the member a movement leaves before what the movement enters", async () => {
  assert.deepEqual(acquired(await resolvePanel({ beside: { list: [["row", "show"], ["option"]] } })), ["urn:col:rows", "urn:col:options", undefined]);
});

// Two things that resolution does today, and that a change of who asks for a member has to keep: what justifies a claim,
// and which locators it names, have to be the same to the one who makes it and the one who checks it.
test("a movement into a collection asks for its members before a selection picks one of them", async () => {
  const select = [{ command: "urn:c:open" }, { member: { collection: "urn:col:rows", locator: "urn:locator:second-row" } }];
  const members = [{ locator: { role: "listitem", accessibleName: "one", features: exact }, matches: { "urn:locator:second-row": true } }];
  assert.deepEqual(acquired(await resolvePanel({ beside: { list: [["home", "open"], ["row"]] } }, { select }, { "urn:col:rows": { complete: true, members } })), ["urn:col:rows", undefined]);
});

test("an explicit observation of a State whose member is unknown acquires it, though nothing else would check it", async () => {
  const panel: Panel = { beside: { list: [["row"]], side: [["idle"]] } };
  assert.deepEqual(acquired(await resolvePanel(panel, { select: [{ observe: "urn:s:row" }] })), ["urn:col:rows", undefined]);
});

// The same obligations of a resolver that states whole paths. The frame opens into a row and a region with one movement.
const framed = await modelOf(panelDocument({ beside: { list: [["row"]], side: [["idle", "go"], ["gone"]] } }));
const opened = createKernel(framed).open({ entry: "urn:e:app" });
const row = observableLeaves(opened).find((leaf) => leaf.vertex === "urn:s:row")!;
const observeRow: ProposedStep = { observe: { session: tester, occurrence: row.id, vertex: row.vertex, vertexOccurrence: row.vertexOccurrence } };
const go: ProposedStep = { move: candidateRef(createKernel(framed).permittedMoves(opened).find((item) => item.edge === "urn:t:go")!), session: tester };
const rowsArrival: ConcreteFrontier = {
  session: tester, kind: "arrival", collection: "urn:col:rows", vertex: "urn:s:row",
  scope: [{ journey: "urn:j:app" }, { journey: "urn:j:list", via: "urn:s:frame" }], entry: "urn:e:list", locators: []
};
const resolved = (steps: readonly ProposedStep[], frontier?: ConcreteFrontier) => replay(framed, { name: "panel" },
  [{ name: "panel", steps: [{ open: { entry: "urn:e:app", session: tester } }, ...steps], ...(frontier ? { frontier } : {}) }], createKernel(framed));

test("a check that could not be made is not passed, and does not use up the opening of the entry",
  { todo: "the movement is emitted after the unmade check, and no operation opens the entry" }, () => {
    const { instructions } = resolved([observeRow, go], rowsArrival);
    assert.deepEqual(instructions.filter(({ instruction }) => instruction.kind === "transition"), []);
    assert.ok(instructions.every((item, index) => item.opensEntry === (index === 0)));
  });

test("a resolver that runs into a required observation is told what is missing without claiming it",
  { todo: "refused as an unresolved member identity" }, () => {
    const { frontier } = resolved([observeRow, go]);
    assert.deepEqual(frontier && "collection" in frontier && [frontier.kind, frontier.collection], ["arrival", "urn:col:rows"]);
  });

test("a claim for a member that nothing owes, moves from or requires is refused, though it is missing",
  { todo: "accepted because the information is absent and nothing else is missing before it" }, () => {
    assert.throws(() => resolved([go], rowsArrival), /frontier/);
  });
