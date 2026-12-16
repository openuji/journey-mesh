// Surface: what presents a Graph node, and the Persona and Touchpoint an experience is performed as, along the actual
// occurrences.
import assert from "node:assert/strict";
import test from "node:test";

import { UjgCompileError } from "../../src/errors.js";
import { assignmentFor } from "../../src/surface/assignment.js";
import { surfacesByNode, type SurfaceModel } from "../../src/surface/model.js";
import { graphOf, occurrenceIn, reaching } from "../support/graph.js";
import { byId } from "../support/records.js";

const graph = graphOf({
  site: { entries: { site: "page" }, composites: { page: ["header", "body"] } },
  header: { entries: { header: "home" }, states: { home: { ask: { kind: "invoking", toEntry: "dialog" } } } },
  body: { entries: { body: "text" }, states: { text: {} } },
  dialog: { entries: { dialog: "question" }, states: { question: {} } }
});
const asking = reaching(graph, "site", "ask");
/** Each Persona with the Journeys of its one Touchpoint. */
const surfaceOf = (personas: Readonly<Record<string, readonly string[]>>): SurfaceModel => ({
  personas: byId(...Object.keys(personas).map((id) => ({ id, touchpoints: [`${id}-device`] }))),
  touchpoints: byId(...Object.entries(personas).map(([id, journeys]) => ({ id: `${id}-device`, journeys }))),
  surfaces: byId()
});
const assigned = (personas: Readonly<Record<string, readonly string[]>>, ...journeys: string[]) =>
  assignmentFor({ surface: surfaceOf(personas) }, asking, journeys.map((journey) => occurrenceIn(asking, journey).id));
const refused = (run: () => unknown, message: RegExp) =>
  assert.throws(run, (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && message.test(error.message));

test("a Graph node is presented by every Surface that names it, in the order they are declared", () => {
  const surfaces = byId({ id: "button", graphNode: "press" }, { id: "heading", graphNode: "home" }, { id: "shortcut", graphNode: "press" });
  const presented = surfacesByNode({ ...surfaceOf({}), surfaces });
  assert.deepEqual([...presented].map(([node, own]) => [node, own.map(({ id }) => id)]), [["press", ["button", "shortcut"]], ["home", ["heading"]]]);
  assert.equal(presented.get("text"), undefined);
});

test("an occurrence is assigned by its own Journey or any that contains it", () => {
  assert.deepEqual(assigned({ alice: ["header"] }, "header"), { personaId: "alice", touchpointId: "alice-device" });
  assert.deepEqual(assigned({ alice: ["site"] }, "header", "body"), { personaId: "alice", touchpointId: "alice-device" });
});

test("an invoked Journey is assigned through the source it returns to", () => {
  assert.deepEqual(assigned({ alice: ["header"] }, "dialog"), { personaId: "alice", touchpointId: "alice-device" });
});

test("no assignment and several are both refused, naming the Journey", () => {
  refused(() => assigned({ alice: ["header"] }, "body"), /No persona\/touchpoint assignment for body/);
  refused(() => assigned({ alice: ["header"], bob: ["site"] }, "header"), /Conflicting persona\/touchpoint assignment for header/);
  refused(() => assigned({ alice: ["header"], bob: ["body"] }, "header", "body"), /Conflicting persona\/touchpoint assignment/);
});
