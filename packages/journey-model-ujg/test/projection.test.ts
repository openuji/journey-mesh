import assert from "node:assert/strict";
import { glob } from "node:fs/promises";
import test from "node:test";

import { loadUjgDocumentGraph, toJourneyMapDocument } from "../src/index.js";
import { Registry } from "../../../vendor/journey-path/src/data/parser.js";
import { exampleDocument, find } from "./ed-fixtures.js";

const project = async (path: string) => toJourneyMapDocument(await loadUjgDocumentGraph(exampleDocument(path)));

test("the renderer's map keeps effect and continuation references; Scenarios holding Steps are its phases, in Step position", async () => {
  const map = await project("nextcloud-filesharing/ujg/filesharing.ujg.yamlld");
  assert.equal(find(map.states, "urn:transition:alice-confirms-share").effectRef, "urn:effect:alice-confirm-share");
  const continuation = find(map.states, "urn:transition:bob-continues-after-share-offer-cleared");
  assert.deepEqual([continuation.fromExitRef, continuation.toEntryRef], ["urn:exit:bob-share-offer-accepted", "urn:entry:bob-pending-share-offer-cleared"]);
  assert.deepEqual(Object.keys(map.phases!).sort(), ["urn:scenario:alice-federated-sharing", "urn:scenario:bob-remote-share"], "the composing root Scenario holds no Step of its own");
  const { phaseRef, compositeStateRef, order } = map.steps!["urn:step:bob-pending-share-offer-cleared"];
  assert.deepEqual([phaseRef, compositeStateRef, order], ["urn:scenario:bob-remote-share", "urn:composite:bob-pending-share-offer-cleared", 1]);
  assert.deepEqual(map.effects!["urn:effect:alice-confirm-share"].producedRefs, ["urn:artifact:federated-share"]);
  assert.deepEqual(map.effects!["urn:effect:bob-accept-share"].consumedRefs, ["urn:artifact:federated-share"]);
  const artifact = map.artifacts!["urn:artifact:federated-share"];
  assert.deepEqual([artifact.sourceTouchpointRef, artifact.targetTouchpointRefs], ["urn:touchpoint:nextcloud-a", ["urn:touchpoint:nextcloud-b"]]);
});

test("every example document projects to a journey map the renderer's Registry reads", async () => {
  const documents: string[] = [];
  for await (const document of glob("*/ujg/**/*.ujg.yamlld", { cwd: exampleDocument("") })) {
    const map = await project(document);
    assert.doesNotThrow(() => new Registry(structuredClone(map) as never), document);
    documents.push(document);
  }
  assert.ok(documents.includes("moodle-usertour-viewport/ujg/usertour.ujg.yamlld"));
});
