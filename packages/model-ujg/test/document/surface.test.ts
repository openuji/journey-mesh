// Surface: what Graph nodes look like, and which Persona reaches which Journeys through which Touchpoint.
import assert from "node:assert/strict";
import test from "node:test";

import { documentOf, invalid, modelOf, recordsOf, startToDone } from "../support/documents.js";

test("Surfaces, Touchpoints and Personas become records", async () => {
  const { surface } = await modelOf(documentOf(["graph", "surface"], ...startToDone(),
    { id: "urn:surface", type: "Surface", label: "Start", graphNode: "urn:start" },
    { id: "urn:web", type: "Touchpoint", channel: "browser", journeys: ["urn:journey"] },
    { id: "urn:reader", type: "Persona", touchpoints: ["urn:web"] }
  ));
  assert.deepEqual(recordsOf(surface.surfaces), [{ id: "urn:surface", label: "Start", graphNode: "urn:start" }]);
  assert.deepEqual(recordsOf(surface.touchpoints), [{ id: "urn:web", journeys: ["urn:journey"], channel: "browser" }]);
  assert.deepEqual(recordsOf(surface.personas), [{ id: "urn:reader", touchpoints: ["urn:web"] }]);
});

test("a Surface shows one Graph node a user can meet", async () => {
  await invalid(documentOf(["graph", "surface"], ...startToDone(), { id: "urn:surface", type: "Surface" }), /urn:surface\.graphNode is required/);
  await invalid(documentOf(["graph", "surface"], ...startToDone(), { id: "urn:surface", type: "Surface", graphNode: "urn:go" }), /urn:go must reference Command or CompositeState or State/);
});
