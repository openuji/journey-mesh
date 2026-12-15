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
  await invalid(withFallback((_fallback, document) => { document.nodes = document.nodes.filter((item) => !["urn:material", "urn:move", "urn:activate"].includes(item.id as string)); }), /urn:fallback: a fallback requires a TransitionMaterialization of the same movement context/);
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
  }), /more than one TransitionMaterialization for the same movement context, input modality and start locator/);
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

test("canonical uniqueness and fallback correspondence cover endpoint locators, start locators, source States and modalities", async () => {
  const withLocators = (extra: Json[]) => fixture((document) => {
    document.nodes.push(
      { id: "urn:loc:a", type: "AccessibleLocator", role: "tabpanel" },
      { id: "urn:loc:b", type: "AccessibleLocator", role: "tabpanel" },
      { id: "urn:loc:c", type: "AccessibleLocator", role: "tabpanel" },
      ...extra
    );
  });
  const mat = (id: string, type: string, fields: Json = {}): Json[] => [
    { id, type, materializationTransition: "urn:transition", materializationModality: "ujgobservability:keyboard", materializationSteps: [`${id}:s`], ...fields },
    { id: `${id}:s`, type: "ActivationStep", stepLocator: "urn:locator" }
  ];

  // Distinct concrete endpoints and distinct physical starting contexts are distinct canonical slots.
  const { operability } = await modelOf(withLocators([
    ...mat("urn:m:ab", "TransitionMaterialization", { materializationSourceLocator: "urn:loc:a", materializationDestinationLocator: "urn:loc:b" }),
    ...mat("urn:fb:ab", "FallbackTransitionMaterialization", { materializationModality: "ujgobservability:pointer", materializationSourceLocator: "urn:loc:a", materializationDestinationLocator: "urn:loc:b" }),
    ...mat("urn:m:ac", "TransitionMaterialization", { materializationSourceLocator: "urn:loc:a", materializationDestinationLocator: "urn:loc:c" }),
    ...mat("urn:m:start-a", "TransitionMaterialization", { materializationStartLocator: "urn:loc:a" }),
    ...mat("urn:m:start-b", "TransitionMaterialization", { materializationStartLocator: "urn:loc:b" })
  ]));
  assert.equal(operability.materializations.get("urn:m:ab")?.sourceLocator, "urn:loc:a");
  assert.equal(operability.materializations.get("urn:m:ab")?.destinationLocator, "urn:loc:b");
  assert.equal(operability.fallbacks.get("urn:fb:ab")?.sourceLocator, "urn:loc:a");

  // Duplicate canonical in the same endpoint slot or same start-locator slot is rejected.
  await invalid(withLocators([
    ...mat("urn:m:1", "TransitionMaterialization", { materializationSourceLocator: "urn:loc:a", materializationDestinationLocator: "urn:loc:b" }),
    ...mat("urn:m:2", "TransitionMaterialization", { materializationSourceLocator: "urn:loc:a", materializationDestinationLocator: "urn:loc:b" })
  ]), /more than one TransitionMaterialization/);
  await invalid(withLocators([
    ...mat("urn:m:1", "TransitionMaterialization", { materializationStartLocator: "urn:loc:a" }),
    ...mat("urn:m:2", "TransitionMaterialization", { materializationStartLocator: "urn:loc:a" })
  ]), /more than one TransitionMaterialization/);

  // Fallback endpoint locators must match a canonical materialization's exact movement context.
  await invalid(withLocators([
    ...mat("urn:fb:mismatch", "FallbackTransitionMaterialization", { materializationSourceLocator: "urn:loc:a", materializationDestinationLocator: "urn:loc:b" })
  ]), /a fallback requires a TransitionMaterialization of the same movement context/);
  await invalid(withLocators([
    ...mat("urn:m:ab", "TransitionMaterialization", { materializationSourceLocator: "urn:loc:a", materializationDestinationLocator: "urn:loc:b" }),
    ...mat("urn:fb:a-only", "FallbackTransitionMaterialization", { materializationSourceLocator: "urn:loc:a" })
  ]), /a fallback requires a TransitionMaterialization of the same movement context/);
});

test("movements from or to a StateCollection member or nested state require matching endpoint locators", async () => {
  const collectionDoc = (transition: Json, endpoints: Json = {}, opts: { member?: boolean; nested?: boolean; listedByList?: boolean } = {}) => {
    const isEntry = transition.type === "InvokingTransition";
    return {
      "@context": [
        "https://ujg.specs.openuji.org/ed/ns/core.context.jsonld",
        "https://ujg.specs.openuji.org/ed/ns/graph.context.jsonld",
        "https://ujg.specs.openuji.org/ed/ns/observability.context.jsonld",
        "https://ujg.specs.openuji.org/ed/ns/operability.context.jsonld"
      ],
      id: "urn:doc", type: "UJGDocument",
      nodes: [
        {
          id: "urn:j", type: "Journey", label: "Mail", entries: [{ id: "urn:e", type: "JourneyEntry", state: "urn:list" }], defaultEntry: "urn:e",
          states: [{ id: "urn:list", type: "State", label: "List", ...(opts.listedByList ? { toEntryTransitions: ["urn:move"] } : {}) }, "urn:row"],
          transitions: [...(isEntry || opts.member || opts.nested ? [] : ["urn:move"])]
        },
        {
          id: "urn:row", type: "CompositeState", label: "Row",
          subjourneys: [{
            id: "urn:row-j", type: "Journey", label: "Row details", entries: [{ id: "urn:row-e", type: "JourneyEntry", state: "urn:closed" }], defaultEntry: "urn:row-e",
            states: [{ id: "urn:closed", type: "State", label: "Closed", ...(isEntry ? { toEntryTransitions: ["urn:move"] } : {}) }, { id: "urn:open", type: "State", label: "Open" }],
            transitions: [...(opts.nested ? ["urn:move"] : [])]
          }]
        },
        { id: "urn:rows", type: "StateCollection", label: "Rows", memberState: "urn:row", memberTransitions: [...(opts.member ? ["urn:move"] : [])] },
        { id: "urn:help-j", type: "Journey", label: "Help", entries: [{ id: "urn:help-e", type: "JourneyEntry", state: "urn:help" }], defaultEntry: "urn:help-e", states: [{ id: "urn:help", type: "State", label: "Help" }], exits: [{ id: "urn:help-x", type: "JourneyExit", label: "Closed" }], transitions: [{ id: "urn:close", type: "Transition", from: "urn:help", to: "urn:help-x" }] },
        { id: "urn:move", ...transition },
        { id: "urn:a", type: "AccessibleLocator", role: "tabpanel" },
        { id: "urn:b", type: "AccessibleLocator", role: "tabpanel" },
        { id: "urn:m", type: "TransitionMaterialization", materializationTransition: "urn:move", materializationModality: "ujgobservability:keyboard", materializationSteps: ["urn:m:s"], ...endpoints },
        { id: "urn:m:s", type: "ActivationStep" }
      ]
    };
  };
  const both = { materializationSourceLocator: "urn:a", materializationDestinationLocator: "urn:b" };
  await load(collectionDoc({ type: "AdjacentTransition", from: "urn:row", to: "urn:row" }, { ...both, materializationDirection: "ujgoperability:forward" }, { member: true }));
  await invalid(collectionDoc({ type: "AdjacentTransition", from: "urn:row", to: "urn:row" }, { materializationSourceLocator: "urn:a", materializationDirection: "ujgoperability:forward" }, { member: true }), /materializationDestinationLocator is required/);
  await invalid(collectionDoc({ type: "AdjacentTransition", from: "urn:row", to: "urn:row" }, { materializationDestinationLocator: "urn:b", materializationDirection: "ujgoperability:backward" }, { member: true }), /materializationSourceLocator is required/);
  await load(collectionDoc({ type: "Transition", from: "urn:list", to: "urn:row" }, { materializationDestinationLocator: "urn:b" }));
  await invalid(collectionDoc({ type: "Transition", from: "urn:list", to: "urn:row" }, { materializationSourceLocator: "urn:a" }), /materializationDestinationLocator is required/);
  await load(collectionDoc({ type: "AdjacentTransition", from: "urn:row", to: "urn:list" }, { materializationDestinationLocator: "urn:b", materializationDirection: "ujgoperability:backward" }));
  await invalid(collectionDoc({ type: "AdjacentTransition", from: "urn:row", to: "urn:list" }, { materializationSourceLocator: "urn:a", materializationDirection: "ujgoperability:backward" }), /materializationDestinationLocator is required/);
  await load(collectionDoc({ type: "Transition", from: "urn:closed", to: "urn:open" }, both, { nested: true }));
  await invalid(collectionDoc({ type: "Transition", from: "urn:closed", to: "urn:open" }, {}, { nested: true }), /materializationSourceLocator is required/);
  await load(collectionDoc({ type: "InvokingTransition", toEntry: "urn:help-e" }, { materializationSourceLocator: "urn:a" }));
  await invalid(collectionDoc({ type: "InvokingTransition", toEntry: "urn:help-e" }), /materializationSourceLocator is required/);
  await invalid(collectionDoc({ type: "InvokingTransition", toEntry: "urn:help-e" }, {}, { listedByList: true }), /materializationSourceLocator is required/);
  await load(collectionDoc({ type: "InvokingTransition", toEntry: "urn:help-e" }, { materializationSourceState: "urn:list" }, { listedByList: true }));

  // Omitted source/destination locators compare equal only to omitted locators for AdjacentTransition fallback correspondence.
  const adjBase = collectionDoc({ type: "AdjacentTransition", from: "urn:list", to: "urn:row" }, { materializationDirection: "ujgoperability:forward" });
  const adjDoc = (extra: Json[]) => ({
    ...adjBase,
    nodes: [...adjBase.nodes.filter((n) => n.id !== "urn:rows"), ...extra]
  });
  await load(adjDoc([
    { id: "urn:fb", type: "FallbackTransitionMaterialization", materializationTransition: "urn:move", materializationDirection: "ujgoperability:forward", materializationModality: "ujgobservability:pointer", materializationStartLocator: "urn:a", materializationSteps: ["urn:fb:s"] },
    { id: "urn:fb:s", type: "ActivationStep" }
  ]));
  await invalid(adjDoc([
    { id: "urn:fb", type: "FallbackTransitionMaterialization", materializationTransition: "urn:move", materializationDirection: "ujgoperability:forward", materializationModality: "ujgobservability:pointer", materializationSourceLocator: "urn:a", materializationSteps: ["urn:fb:s"] },
    { id: "urn:fb:s", type: "ActivationStep" }
  ]), /a fallback requires a TransitionMaterialization of the same movement context/);
  await invalid(adjDoc([
    { id: "urn:fb", type: "FallbackTransitionMaterialization", materializationTransition: "urn:move", materializationDirection: "ujgoperability:backward", materializationModality: "ujgobservability:pointer", materializationSteps: ["urn:fb:s"] },
    { id: "urn:fb:s", type: "ActivationStep" }
  ]), /a fallback requires a TransitionMaterialization of the same movement context/);
});
