import assert from "node:assert/strict";
import test from "node:test";

import { compileUjgJourneyPlan, UjgCompileError } from "../src/index.js";
import { combineUjgDocumentGraphs } from "../src/imports.js";
import { buildUjgModel } from "../src/versions/ed/build.js";
import { createKernel } from "../src/planner/kernel.js";
import { candidateRef } from "../src/planner/resolver.js";
import { replay } from "../src/planner/replay.js";
import { documentOf, load } from "./support/documents.js";
import { concreteFiles, fileRepresentation, memberOptions } from "./support/concrete.js";

const source = documentOf(["graph", "surface"],
  { id: "urn:source", type: "Journey", entries: [{ id: "urn:start", type: "JourneyEntry", state: "urn:link" }], states: [
    { id: "urn:link", type: "State", toEntryTransitions: [{ id: "urn:open", type: "OutgoingTransition", entrySelector: "urn:dynamic", command: "urn:go" }] }
  ] },
  { id: "urn:dynamic", type: "EntrySelector" }, { id: "urn:go", type: "Command" }
);
const definitions = documentOf(["graph", "observability", "surface"], ...source.nodes,
  { id: "urn:persona", type: "Persona", touchpoints: ["urn:touchpoint"] }, { id: "urn:touchpoint", type: "Touchpoint", journeys: ["urn:source", "urn:late"] },
  { id: "urn:late", type: "Journey", entries: [{ id: "urn:late-entry", type: "JourneyEntry", state: "urn:late-state" }], states: [{ id: "urn:late-state", type: "State" }] },
  { id: "urn:fixture-locator", type: "CustomLocator" }
);
definitions.id = "urn:available";

test("validated definitions and fixture locators become available without modifying authored UJG", async () => {
  const authored = await load(source), available = await load(definitions);
  const before = JSON.stringify(authored);
  const model = buildUjgModel(combineUjgDocumentGraphs(authored, [available]));
  assert.equal(model.observability.locators.has("urn:fixture-locator"), true);
  const kernel = createKernel(model, { structure: { selections: [{ source: { scope: [{ journey: "urn:source" }], vertex: "urn:link" }, selector: "urn:dynamic", entries: ["urn:late-entry"] }] } });
  const open = kernel.open({ entry: "urn:start" });
  const candidate = kernel.candidates(open)[0]!;
  assert.deepEqual([candidate.toEntry, candidate.target, candidate.supported], ["urn:late-entry", "urn:late-state", true]);
  const session = { personaId: "urn:persona", touchpointId: "urn:touchpoint" };
  const result = replay(model, { name: "external" }, [{ name: "late", steps: [{ open: { entry: "urn:start", session } }, { move: candidateRef(candidate), session }] }], kernel);
  const last = result.instructions.at(-1)!.instruction;
  assert.ok(last.kind === "state");
  assert.equal(last.vertex, "urn:late-state");
  assert.equal(JSON.stringify(authored), before);
  let received = false;
  await assert.rejects(compileUjgJourneyPlan(authored, { availableDefinitions: [available], resolver: { use: "external" }, resolvers: {
    external: { name: "external", resolve(input) { received = input.model.graph.entries.has("urn:late-entry"); return [{ name: "late", steps: [{ open: { entry: "urn:start", session } }] }]; } }
  } }), /unsupported-feature:.*Expected one Surface/);
  assert.equal(received, true);
});

test("structural concrete resolution never masquerades as an executable test plan", async () => {
  await assert.rejects(compileUjgJourneyPlan(concreteFiles, { representation: fileRepresentation(), resolver: { use: "scenario", options: memberOptions } }),
    (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && /member-specific execution information/.test(error.message));
});
