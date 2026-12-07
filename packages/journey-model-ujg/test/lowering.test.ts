import assert from "node:assert/strict";
import test from "node:test";

import type { JourneyPlan, TransitionPlanOperation } from "@openuji/journey-execution-model";

import { compileUjgJourneyPlan } from "../src/index.js";
import { exampleDocument, find } from "./ed-fixtures.js";

// The Nextcloud reference document is the one document that models effects on shared artifacts, localized accessible
// names, context locators and repeated surface instances, so lowering is checked on it.
const plan = await compileUjgJourneyPlan(exampleDocument("nextcloud-filesharing/ujg/filesharing.ujg.yamlld"), { journeyId: "urn:scenario:federated-sharing" });

function transition(plan: JourneyPlan, id: string): TransitionPlanOperation {
  const operation = plan.operations.find((item) => item.kind === "transition" && item.transition.id === id);
  assert.ok(operation?.kind === "transition", `no transition operation for ${id}`);
  return operation;
}

test("an Effect lowers with the Artifacts it produces and consumes, named in the document's default Locale", () => {
  const confirm = transition(plan, "urn:transition:alice-confirms-share");
  assert.equal(confirm.transition.effectRef, "urn:effect:alice-confirm-share");
  assert.deepEqual(confirm.effects.map((effect) => effect.id), ["urn:effect:alice-confirm-share"]);
  const [artifact] = confirm.effects[0].produced;
  assert.deepEqual([artifact.id, artifact.name, artifact.sourceTouchpointRef, artifact.targetTouchpointRefs],
    ["urn:artifact:federated-share", "report.pdf", "urn:touchpoint:nextcloud-a", ["urn:touchpoint:nextcloud-b"]]);
  const accept = transition(plan, "urn:transition:bob-accepts-share");
  assert.deepEqual(accept.effects.map((effect) => [effect.id, effect.consumedRefs, effect.consumed.map((item) => item.id)]),
    [["urn:effect:bob-accept-share", ["urn:artifact:federated-share"], ["urn:artifact:federated-share"]]]);
});

test("locators carry what executors match on: role, localized accessible name, features, contexts and surface instance keys", () => {
  const save = find(plan.operations, "urn:locator:save-share-button");
  assert.deepEqual([save.role, save.accessibleName], ["button", "Save share"]);
  assert.deepEqual((save.contexts as { id: string }[]).map((context) => context.id), ["urn:locator:sharing-panel"]);
  const recipient = find(plan.operations, "urn:locator:remote-recipient-entry");
  assert.deepEqual((recipient.features as { name: string; value: string }[]).map((feature) => [feature.name, feature.value]), [["federated-cloud-id", "*"]]);
  const confirmed = find(plan.operations, "urn:obs:alice-share-confirmed-presence");
  const resolver = confirmed.surfaceInstanceResolver as { id: string; instanceKeyFeature: { name: string } };
  assert.deepEqual([resolver.id, resolver.instanceKeyFeature.name], ["urn:resolver:artifact-instance", "file-id"]);
});
