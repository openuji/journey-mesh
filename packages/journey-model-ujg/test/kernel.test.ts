import assert from "node:assert/strict";
import test from "node:test";

import { loadUjgDocumentGraph } from "../src/index.js";
import { buildUjgModel } from "../src/model/build.js";
import { assignmentFor } from "../src/semantics/assignment.js";
import type { Candidate } from "../src/semantics/candidates.js";
import { currentLeaves, emptyConfiguration, type Configuration } from "../src/semantics/configuration.js";
import { apply, candidates } from "../src/semantics/kernel.js";
import { activateRoot, replaceVertex } from "../src/semantics/scope.js";

const model = buildUjgModel(await loadUjgDocumentGraph(new URL("./fixtures/ed/semantics/moves.yamlld", import.meta.url)));
const start = () => activateRoot(model, emptyConfiguration, "urn:e:site");
const occurrence = (configuration: Configuration, journey: string) => [...configuration.journeys.values()].find((item) => item.journey === journey)!;
const at = (entry: string) => {
  const { configuration, occurrence: root } = start();
  return replaceVertex(model, configuration, root, { vertex: "urn:s:page", selection: new Map([["urn:j:body", entry]]) });
};
const edges = (list: readonly Candidate[]) => list.map((item) => `${item.edge}${item.supported ? "" : "!"}`);
const leaves = (configuration: Configuration) => currentLeaves(configuration).map((item) => item.vertex).sort();
const take = (configuration: Configuration, edge: string) => apply(model, configuration, candidates(model, configuration).find((item) => item.edge === edge)!);

test("candidates cover every active occurrence, supported or not, in a stable frozen order", () => {
  const { configuration } = start();
  assert.deepEqual(edges(candidates(model, configuration)), ["urn:t:close", "urn:t:adjacent!", "urn:t:finish", "urn:ct:help", "urn:t:open-menu"]);
  assert.deepEqual(candidates(model, configuration), candidates(model, configuration));
  assert.ok(Object.isFrozen(candidates(model, configuration)) && Object.isFrozen(candidates(model, configuration)[0]));
  const composition = candidates(model, configuration).find((item) => item.rule === "composition")!;
  assert.equal(composition.targetJourney, occurrence(configuration, "urn:j:body").id);
});

test("a child exit without a continuation leaves its siblings; a continuation is required and leaves the whole scope", () => {
  const { configuration } = start();
  const finished = take(configuration, "urn:t:finish");
  assert.deepEqual(leaves(finished), ["urn:s:home"]);
  const site = occurrence(finished, "urn:j:site").id;
  const required = candidates(model, finished).filter((item) => item.source === site && item.required);
  assert.deepEqual(required.map((item) => `${item.rule} ${item.edge}`), ["exit-continuation urn:t:leave-on-done"]);
  const left = apply(model, finished, required[0]);
  assert.deepEqual(leaves(left), ["urn:s:leave"]);
  assert.equal(left.composites.size, 0);
});

test("a continuation into the same composite with a selected entry renews every child", () => {
  const help = at("urn:e:body-help");
  const retried = take(help, "urn:t:retry");
  const again = take(retried, "urn:t:again");
  assert.deepEqual(leaves(again), ["urn:s:home", "urn:s:second"]);
  assert.notEqual(occurrence(again, "urn:j:header").id, occurrence(help, "urn:j:header").id);
});

test("nested continuations remove only the scope each one leaves", () => {
  const wizard = at("urn:e:body-wizard");
  const stepped = take(wizard, "urn:t:step-done");
  assert.deepEqual(leaves(stepped), ["urn:s:home"]);
  const bodyDone = take(stepped, "urn:t:wizard-done");
  assert.equal(occurrence(bodyDone, "urn:j:steps"), undefined);
  assert.equal(occurrence(bodyDone, "urn:j:body").status, "exited");
  assert.deepEqual(leaves(bodyDone), ["urn:s:home"]);
  assert.deepEqual(leaves(take(bodyDone, "urn:t:leave-on-done")), ["urn:s:leave"]);
});

test("applying a stale or unsupported candidate fails", () => {
  const { configuration } = start();
  const finish = candidates(model, configuration).find((item) => item.edge === "urn:t:finish")!;
  const after = apply(model, configuration, finish);
  assert.throws(() => apply(model, after, finish), /not offered by the current configuration/);
  assert.throws(() => apply(model, configuration, candidates(model, configuration).find((item) => item.rule === "adjacent")!), /not supported/);
});

test("assignment follows the actual ancestry and keeps conflict diagnostics", async () => {
  const document = (await import("../src/text.js")).readUjgText(await (await import("node:fs/promises")).readFile(new URL("./fixtures/ed/semantics/moves.yamlld", import.meta.url), "utf8")) as { "@context": string[]; nodes: Record<string, unknown>[] };
  document["@context"].push("https://ujg.specs.openuji.org/ed/ns/surface.context.jsonld");
  document.nodes.push({ id: "urn:tp:web", type: "Touchpoint", journeys: ["urn:j:header"] }, { id: "urn:p:alice", type: "Persona", touchpoints: ["urn:tp:web"] });
  const assigned = buildUjgModel(await loadUjgDocumentGraph(document as never));
  const { configuration } = activateRoot(assigned, emptyConfiguration, "urn:e:site");
  assert.deepEqual(assignmentFor(assigned, configuration, [occurrence(configuration, "urn:j:header").id]), { personaId: "urn:p:alice", touchpointId: "urn:tp:web" });
  assert.throws(() => assignmentFor(assigned, configuration, [occurrence(configuration, "urn:j:body").id]), /No persona\/touchpoint assignment for urn:j:body/);
  document.nodes.push({ id: "urn:tp:app", type: "Touchpoint", journeys: ["urn:j:site"] }, { id: "urn:p:bob", type: "Persona", touchpoints: ["urn:tp:app"] });
  const conflicting = buildUjgModel(await loadUjgDocumentGraph(document as never));
  const conflict = activateRoot(conflicting, emptyConfiguration, "urn:e:site").configuration;
  assert.throws(() => assignmentFor(conflicting, conflict, [occurrence(conflict, "urn:j:header").id]), /Conflicting persona\/touchpoint assignment/);
});
