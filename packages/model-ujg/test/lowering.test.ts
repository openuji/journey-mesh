import assert from "node:assert/strict";
import test from "node:test";

import type { JourneyPlan, TransitionPlanOperation } from "@journey-mesh/execution-model";
import type { RequiredMovement } from "@journey-mesh/plugin";

import { compileUjgJourneyPlan, resolveUjgJourneyPath, type UjgDocument } from "../src/index.js";
import { exampleDocument, find, minimalFixture } from "./ed-fixtures.js";

// The Nextcloud reference document is the one document that models effects on shared artifacts, localized accessible
// names, context locators and repeated surface instances, so lowering is checked on it.
const path = await resolveUjgJourneyPath(exampleDocument("nextcloud-filesharing/ujg/filesharing.ujg.yamlld"), { journeyId: "urn:scenario:federated-sharing" });

function movement(id: string): RequiredMovement {
  const step = path.steps.find((item) => item.kind === "required-movement" && item.transition.id === id);
  assert.ok(step?.kind === "required-movement", `no required movement for ${id}`);
  return step;
}

function transition(plan: JourneyPlan, id: string): TransitionPlanOperation {
  const operation = plan.operations.find((item) => item.kind === "transition" && item.transition.id === id);
  assert.ok(operation?.kind === "transition", `no transition operation for ${id}`);
  return operation;
}

test("an Effect lowers with the Artifacts it produces and consumes, named in the document's default Locale", () => {
  const confirm = movement("urn:transition:alice-confirms-share");
  assert.equal(confirm.transition.effectRef, "urn:effect:alice-confirm-share");
  assert.deepEqual(confirm.effects.map((effect) => effect.id), ["urn:effect:alice-confirm-share"]);
  const [artifact] = confirm.effects[0].produced;
  assert.deepEqual([artifact.id, artifact.name, artifact.sourceTouchpointRef, artifact.targetTouchpointRefs],
    ["urn:artifact:federated-share", "report.pdf", "urn:touchpoint:nextcloud-a", ["urn:touchpoint:nextcloud-b"]]);
  const accept = movement("urn:transition:bob-accepts-share");
  assert.deepEqual(accept.effects.map((effect) => [effect.id, effect.consumedRefs, effect.consumed.map((item) => item.id)]),
    [["urn:effect:bob-accept-share", ["urn:artifact:federated-share"], ["urn:artifact:federated-share"]]]);
});

test("locators carry what executors match on: role, localized accessible name, features, contexts and surface instance keys", () => {
  const save = find(path.steps, "urn:locator:save-share-button");
  assert.deepEqual([save.role, save.accessibleName], ["button", "Save share"]);
  assert.deepEqual((save.contexts as { id: string }[]).map((context) => context.id), ["urn:locator:sharing-panel"]);
  const recipient = find(path.steps, "urn:locator:remote-recipient-entry");
  assert.deepEqual((recipient.features as { name: string; value: string }[]).map((feature) => [feature.name, feature.value]), [["federated-cloud-id", "*"]]);
  const confirmed = find(path.steps, "urn:obs:alice-share-confirmed-presence");
  const resolver = confirmed.surfaceInstanceResolver as { id: string; instanceKeyFeature: { name: string } };
  assert.deepEqual([resolver.id, resolver.instanceKeyFeature.name], ["urn:resolver:artifact-instance", "file-id"]);
});

test("Operability lowering preserves ShortcutStep, startLocator, step extensions, descriptive moves, standard move kinds, and text-entry focus moves", async () => {
  const focusKinds = ["nextStop", "previousStop", "nextItem", "previousItem", "firstItem", "lastItem"] as const;
  const moveKinds = ["nextPage", "previousPage"] as const;
  const document = minimalFixture();
  const keyboardSteps: string[] = [];
  let previous: string | undefined;
  const pushStep = (node: Record<string, unknown>) => {
    document.nodes.push(node as never);
    keyboardSteps.push(node["@id"] as string);
    previous = node["@id"] as string;
  };
  for (const kind of [...focusKinds, ...moveKinds]) {
    pushStep({ "@id": `urn:step:${kind}`, "@type": "MoveStep", stepMoveKind: `ujgoperability:${kind}`, ...(previous ? { previousStep: previous } : {}) });
  }
  pushStep({ "@id": "urn:step:descriptive", "@type": "MoveStep", previousStep: previous });
  pushStep({ "@id": "urn:step:custom", "@type": "MoveStep", previousStep: previous, stepMoveKind: "urn:move:custom", extensions: { "https://example.org/ext": { custom: true } } });
  pushStep({ "@id": "urn:step:shortcut", "@type": "ShortcutStep", previousStep: previous, stepLocator: "urn:locator", extensions: { "https://example.org/ext": { key: "Control+Enter" } } });
  document.nodes.push(
    { "@id": "urn:move:custom", "@type": "MoveKind", label: "Custom scroll" },
    { "@id": "urn:loc:start", "@type": "AccessibleLocator", role: "main" },
    { "@id": "urn:openuji:input-modality:keyboard-text-entry", "@type": "InputModality", label: "Keyboard text entry" },
    { "@id": "urn:material:pointer", "@type": "TransitionMaterialization", materializationTransition: "urn:transition", materializationModality: "ujgobservability:pointer", materializationSteps: ["urn:step:point", "urn:step:press"] },
    { "@id": "urn:step:point", "@type": "MoveStep", stepMoveKind: "ujgoperability:pointAt" },
    { "@id": "urn:step:press", "@type": "ActivationStep", previousStep: "urn:step:point", stepLocator: "urn:locator" },
    { "@id": "urn:material:text", "@type": "TransitionMaterialization", materializationTransition: "urn:transition", materializationModality: "urn:openuji:input-modality:keyboard-text-entry", materializationSteps: ["urn:step:focus-field"] },
    { "@id": "urn:step:focus-field", "@type": "MoveStep", stepMoveKind: "ujgoperability:nextStop", stepLocator: "urn:locator" }
  );
  const keyboardMaterial = document.nodes.find((node) => node["@id"] === "urn:material")!;
  keyboardMaterial.materializationStartLocator = "urn:loc:start";
  keyboardMaterial.materializationSteps = keyboardSteps;
  keyboardMaterial.extensions = { "https://example.org/ext": { note: "opaque" } };
  document.nodes = document.nodes.filter((node) => node["@id"] !== "urn:move" && node["@id"] !== "urn:activate");

  const compiled = await compileUjgJourneyPlan(document as UjgDocument, { journeyId: "urn:scenario" });
  const go = transition(compiled, "urn:transition");
  assert.equal(go.interaction.kind, "input");
  const byId = new Map(go.interaction.materializations.map((item) => [item.id, item]));

  const keyboard = byId.get("urn:material")!;
  assert.equal(keyboard.startLocator?.id, "urn:loc:start");
  assert.deepEqual(keyboard.extensions, { "https://example.org/ext": { note: "opaque" } });
  assert.deepEqual(
    keyboard.steps.slice(0, focusKinds.length + moveKinds.length).map((step) => [step.moveKind?.id, step.moveKind?.type]),
    [...focusKinds.map((kind) => [`operability:${kind}`, "focus"]), ...moveKinds.map((kind) => [`operability:${kind}`, "move"])]
  );
  const [descriptive, custom, shortcut] = keyboard.steps.slice(focusKinds.length + moveKinds.length);
  assert.deepEqual([descriptive.kind, descriptive.moveKind], ["move", undefined]);
  assert.deepEqual([custom.moveKind?.id, custom.moveKind?.type, custom.extensions], ["urn:move:custom", "move", { "https://example.org/ext": { custom: true } }]);
  assert.deepEqual([shortcut.kind, shortcut.locator?.id, shortcut.extensions], ["shortcut", "urn:locator", { "https://example.org/ext": { key: "Control+Enter" } }]);

  const pointer = byId.get("urn:material:pointer")!;
  assert.deepEqual([pointer.steps[0].moveKind?.id, pointer.steps[0].moveKind?.type, pointer.steps[0].locator], ["operability:pointAt", "move", undefined]);

  const textEntry = byId.get("urn:material:text")!;
  assert.deepEqual(textEntry.steps.map((step) => [step.kind, step.moveKind?.id, step.locator?.id]), [["move", "operability:nextStop", "urn:locator"]]);
});
