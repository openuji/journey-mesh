// Artifact: an EffectResource that passes between Touchpoints.
import assert from "node:assert/strict";
import test from "node:test";

import { documentOf, invalid, modelOf, recordsOf, startToDone } from "../support/documents.js";

test("an Artifact becomes a record that names its copy and Touchpoints", async () => {
  const { artifact } = await modelOf(documentOf(["graph", "surface", "l10n", "effect", "artifact"], ...startToDone(),
    { id: "urn:web", type: "Touchpoint", journeys: ["urn:journey"] }, { id: "urn:inbox", type: "Touchpoint", journeys: ["urn:journey"] },
    { id: "urn:mail-name", type: "MessageMeta" },
    { id: "urn:mail", type: "Artifact", label: "Mail", name: "urn:mail-name", sourceTouchpoint: "urn:web", targetTouchpoints: ["urn:inbox"] }
  ));
  assert.deepEqual(recordsOf(artifact.artifacts), [{ id: "urn:mail", label: "Mail", name: "urn:mail-name", sourceTouchpoint: "urn:web", targetTouchpoints: ["urn:inbox"] }]);
});

test("an Artifact reaches Touchpoints only", async () => {
  await invalid(documentOf(["graph", "artifact"], ...startToDone(), { id: "urn:mail", type: "Artifact", targetTouchpoints: ["urn:journey"] }), /urn:journey must reference Touchpoint/);
});
