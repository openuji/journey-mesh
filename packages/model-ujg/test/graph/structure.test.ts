// What the authored structure says by itself, before anything is current.
import assert from "node:assert/strict";
import test from "node:test";

import { exitTransitions } from "../../src/graph/edges.js";
import { holdersOf } from "../../src/graph/model.js";
import { graphOf } from "../support/graph.js";

const ids = (items: readonly Readonly<{ id: string }>[]) => items.map(({ id }) => id);

test("a Journey exits by its own Transitions to its own JourneyExits, not by those of a child", () => {
  const model = graphOf({
    wizard: {
      entries: { wizard: "details" }, composites: { details: ["form"] }, states: { summary: {} }, exits: ["finished", "cancelled"],
      transitions: { next: { from: "details", fromExit: "valid", to: "summary" }, finish: { from: "summary", to: "finished" }, cancel: { from: "details", to: "cancelled" } }
    },
    form: { entries: { form: "field" }, states: { field: {} }, exits: ["valid"], transitions: { submit: { from: "field", to: "valid" } } },
    page: { entries: { page: "text" }, states: { text: {} } }
  });
  assert.deepEqual(["wizard", "form", "page"].map((journey) => ids(exitTransitions(model, journey))), [["finish", "cancel"], ["submit"], []]);
});

test("a Journey is held by every CompositeState it is a child of, owned by a Journey or not; a root Journey by none", () => {
  const form = { entries: { form: "field" }, states: { field: {} } };
  const model = graphOf({ site: { entries: { site: "page" }, composites: { page: ["form", "aside"] } }, form, aside: { entries: { aside: "hint" }, states: { hint: {} } } }, { composites: { alone: ["form"] } });
  assert.deepEqual(["form", "aside", "site"].map((journey) => ids(holdersOf(model, journey))), [["page", "alone"], ["page"], []]);
});
