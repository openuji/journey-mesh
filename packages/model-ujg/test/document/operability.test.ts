// Operability: how a user performs a transition, and which materializations a document may declare for it.
import assert from "node:assert/strict";
import test from "node:test";

import { edFixture, find } from "../ed-fixtures.js";
import { fixture, invalid, load, modelOf, recordsOf } from "../support/documents.js";

type Json = Record<string, unknown>;

test("a TransitionMaterialization becomes a record with its steps in previousStep order", async () => {
  const { operability } = await modelOf(fixture((document) => {
    Object.assign(find(document, "urn:material"), { materializationStartLocator: "urn:locator", extensions: { "urn:vendor:path": { found: true } } });
  }));
  assert.deepEqual(recordsOf(operability.materializations), [{
    id: "urn:material", extensions: { "urn:vendor:path": { found: true } }, transition: "urn:transition", modality: "observability:keyboard",
    steps: ["urn:move", "urn:activate"], startLocator: "urn:locator"
  }]);
  assert.deepEqual(recordsOf(operability.materializationSteps), [
    { id: "urn:move", kind: "move", locator: "urn:locator", moveKind: "operability:nextItem" },
    { id: "urn:activate", kind: "activation", previous: "urn:move", locator: "urn:locator" }
  ]);
});

test("the standard move kinds exist in every document", async () => {
  const { operability } = await modelOf(edFixture());
  assert.deepEqual(operability.moveKinds.get("operability:nextItem"), { id: "operability:nextItem", kind: "focus" });
  assert.deepEqual(operability.moveKinds.get("operability:pointAt"), { id: "operability:pointAt", kind: "move" });
});

/** The fixture with a pointer path beside its keyboard path, declared as a fallback. */
const withFallback = (change: (fallback: Json, document: ReturnType<typeof edFixture>) => void = () => {}) => fixture((document) => {
  const fallback: Json = {
    id: "urn:fallback", type: "FallbackTransitionMaterialization", materializationTransition: "urn:transition",
    materializationModality: "ujgobservability:pointer", materializationSteps: ["urn:click"]
  };
  document.nodes.push(fallback, { id: "urn:click", type: "ActivationStep", stepLocator: "urn:locator" });
  change(fallback, document);
});

test("a fallback becomes a record of its own beside its primary", async () => {
  const { operability } = await modelOf(withFallback());
  assert.deepEqual([operability.materializations, operability.fallbacks].map((table) => [...table.keys()]), [["urn:material"], ["urn:fallback"]]);
  assert.deepEqual(operability.fallbacks.get("urn:fallback"), { id: "urn:fallback", transition: "urn:transition", modality: "observability:pointer", steps: ["urn:click"] });
});

test("a fallback follows the rules of every materialization and needs a primary", async () => {
  await invalid(withFallback((_fallback, document) => { document.nodes = document.nodes.filter((item) => !["urn:material", "urn:move", "urn:activate"].includes(item.id as string)); }), /urn:fallback: a fallback requires a TransitionMaterialization of the same transition and direction/);
  await invalid(withFallback((fallback) => { fallback.type = ["FallbackTransitionMaterialization", "TransitionMaterialization"]; }), /urn:fallback: a materialization is either a primary or a fallback/);
  await invalid(withFallback((fallback) => { delete fallback.materializationSteps; }), /urn:fallback\.materializationSteps is required/);
  await invalid(withFallback((fallback) => { fallback.materializationSteps = ["urn:click", "urn:activate"]; }), /urn:activate: materialization step belongs to more than one materialization/);
  await invalid(withFallback((fallback) => { fallback.materializationDirection = "ujgoperability:forward"; }), /urn:fallback: direction is required exactly for AdjacentTransition/);
});

test("steps form one chain, kinds exclude each other and directions belong to adjacency", async () => {
  await invalid(fixture((document) => { delete find(document, "urn:activate").previousStep; }), /exactly one first step/);
  await invalid(fixture((document) => { find(document, "urn:material").materializationModality = "ujgobservability:pointer"; }), /pointer materializations cannot use focus moves/);
  await invalid(fixture((document) => {
    document.nodes.push({ id: "urn:material-2", type: "TransitionMaterialization", materializationTransition: "urn:transition", materializationModality: "ujgobservability:keyboard", materializationSteps: ["urn:press"] }, { id: "urn:press", type: "ActivationStep", stepLocator: "urn:locator" });
  }), /more than one TransitionMaterialization for one direction and input modality/);
  await load(fixture((document) => {
    document.nodes.push({ id: "urn:material-2", type: "TransitionMaterialization", materializationTransition: "urn:transition", materializationModality: "ujgobservability:pointer", materializationSteps: ["urn:click"] }, { id: "urn:click", type: "ActivationStep", stepLocator: "urn:locator" });
  }));
  await invalid(fixture((document) => { find(document, "urn:move").type = ["MoveStep", "ActivationStep"]; }), /materialization step types are exclusive/);
  await invalid(fixture((document) => { document.nodes.push({ id: "urn:bad-kind", type: ["FocusMoveKind", "MoveKind"] }); }), /move kind types are exclusive/);
  await invalid(fixture((document) => { document.nodes.push({ id: "urn:sideways", type: "MaterializationDirection" }); }), /only forward and backward directions exist/);
  await invalid(fixture((document) => { document.nodes.push({ id: "urn:orphan", type: "ActivationStep", stepLocator: "urn:locator" }); }), /materialization step has no owning materialization/);
  await invalid(fixture((document) => {
    (find(document, "urn:child").exits = [{ id: "urn:exit", type: "JourneyExit" }]);
    (find(document, "urn:journey").states as Json[]).push({ id: "urn:after", type: "State" });
    (find(document, "urn:journey").transitions = [{ id: "urn:cont", type: "Transition", from: "urn:composite", fromExit: "urn:exit", to: "urn:after" }]);
    find(document, "urn:material").materializationTransition = "urn:cont";
  }), /a transition with fromExit cannot be materialized/);
  await invalid(fixture((document) => { find(document, "urn:material").materializationDirection = "ujgoperability:forward"; }), /direction is required exactly for AdjacentTransition/);
  await invalid(fixture((document) => {
    find(document, "urn:transition").type = "AdjacentTransition";
    delete find(document, "urn:transition").command;
  }), /direction is required exactly for AdjacentTransition/);
  await invalid(fixture((document) => { find(document, "urn:material").materializationSourceState = "urn:done"; }), /source State must offer the entry transition or be nested in its source CompositeState/);
  await invalid(fixture((document) => {
    document.nodes.push({ id: "urn:material-2", type: "TransitionMaterialization", materializationTransition: "urn:transition", materializationModality: "ujgobservability:pointer", materializationSteps: ["urn:activate"] });
  }), /belongs to more than one materialization/);
  await invalid(fixture((document) => {
    document.nodes.push({ id: "urn:other-step", type: "MoveStep", stepMoveKind: "ujgoperability:nextStop" });
    find(document, "urn:activate").previousStep = "urn:other-step";
  }), /predecessor urn:other-step is outside the materialization/);
  await invalid(fixture((document) => { find(document, "urn:move").stepMoveKind = "ujgoperability:pointAt"; }), /pointAt requires pointer modality/);
  await invalid(fixture((document) => {
    document.nodes.push({ id: "urn:fork", type: "ActivationStep", previousStep: "urn:move", stepLocator: "urn:locator" });
    (find(document, "urn:material").materializationSteps as string[]).push("urn:fork");
  }), /two steps follow the same predecessor/);
  await invalid(fixture((document) => {
    document.nodes.push(
      { id: "urn:cycle-a", type: "MoveStep", previousStep: "urn:cycle-b", stepMoveKind: "ujgoperability:nextStop" },
      { id: "urn:cycle-b", type: "MoveStep", previousStep: "urn:cycle-a", stepMoveKind: "ujgoperability:nextStop" }
    );
    (find(document, "urn:material").materializationSteps as string[]).push("urn:cycle-a", "urn:cycle-b");
  }), /disconnected or cyclic step chain/);
});
