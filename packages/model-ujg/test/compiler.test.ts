import assert from "node:assert/strict";
import test from "node:test";

import { compileUjgJourneyPlan, resolveUjgJourneyPath, toJourneyMapDocument, type UjgDocument } from "../src/index.js";
import { Registry } from "../../../vendor/journey-path/src/data/parser.js";
import { edContext, edFixture } from "./ed-fixtures.js";
import { specDocument } from "./support/documents.js";
import { withSelect } from "./support/resolvers.js";

const document: UjgDocument & { nodes: NonNullable<UjgDocument["nodes"]> } = {
  "@context": ["core", "graph", "surface", "scenario", "entry-binding", "observability", "l10n"].map(edContext),
  "@id": "urn:test:document",
  "@type": "UJGDocument",
  nodes: [
    { "@id": "urn:index", "@type": "JourneyEntryIndex", entries: ["urn:entry"] },
    { "@id": "urn:composite", "@type": "CompositeState", label: "Composite", subjourneys: ["urn:journey"] },
    { "@id": "urn:journey", "@type": "Journey", defaultEntry: "urn:entry", entries: ["urn:entry"], states: ["urn:state"], transitions: [] },
    { "@id": "urn:entry", "@type": "JourneyEntry", state: "urn:state" },
    { "@id": "urn:entry-binding", "@type": "EntryBinding", entry: "urn:entry", bindingValue: "application.entry" },
    { "@id": "urn:state", "@type": "State", label: "Ready" },
    { "@id": "urn:surface", "@type": "Surface", graphNode: "urn:state" },
    { "@id": "urn:touchpoint", "@type": "Touchpoint", journeys: ["urn:journey"] },
    { "@id": "urn:persona", "@type": "Persona", touchpoints: ["urn:touchpoint"] },
    { "@id": "urn:locator", "@type": "AccessibleLocator", role: "main" },
    { "@id": "urn:observation-event:presence", "@type": "ObservationEvent" },
    { "@id": "urn:observation", "@type": "ObservationBinding", observeSurface: "urn:surface", observationEvent: "urn:observation-event:presence", expectedMatchCount: 1, locators: ["urn:locator"] },
    { "@id": "urn:phase:setup", "@type": "Scenario" },
    { "@id": "urn:step", "@type": "Step", scenario: "urn:phase:setup", subject: "urn:composite" }
  ]
};

test("compiler returns a detached deeply frozen plan with immutable setup metadata", async () => {
  const input = structuredClone(document);
  const plan = await compileUjgJourneyPlan(input, { journeyId: "urn:phase:setup" });

  assert.deepEqual(input, document);
  assert.equal(plan.operations.length, 1);
  assert.equal(plan.operations[0]?.source?.references?.phaseId, "urn:phase:setup");
  assert.ok(Object.isFrozen(plan));
  assert.ok(Object.isFrozen(plan.operations));
  assert.ok(Object.isFrozen(plan.operations[0]));
  assert.ok(Object.isFrozen(plan.operations[0]?.source?.references));
  assert.throws(() => Object.assign(plan.operations[0]!, { actorId: "changed" }), TypeError);
});

test("CustomLocator extensions remain opaque, detached data for executor interpretation", async () => {
  const input = structuredClone(document);
  const locator = input.nodes.find((node) => node["@id"] === "urn:locator")!;
  locator["@type"] = "CustomLocator";
  delete locator.role;
  locator.extensions = { "urn:example:locator": { query: "target" } };
  const plan = await compileUjgJourneyPlan(input);
  const operation = plan.operations[0];
  assert.equal(operation.kind, "state");
  if (operation.kind !== "state") throw new Error("Expected state operation");
  const resolved = operation.target.bindings[0].locators[0];
  assert.deepEqual(resolved.extensions, locator.extensions);
  assert.ok(Object.isFrozen(resolved.extensions));
  (locator.extensions as { "urn:example:locator": { query: string } })["urn:example:locator"].query = "changed";
  assert.deepEqual(resolved.extensions, { "urn:example:locator": { query: "target" } });
});

test("command surfaces supply activation without changing the UJG transition or effect", async () => {
  const input = structuredClone(document);
  const journey = input.nodes.find((node) => node["@id"] === "urn:journey")!;
  journey.states = ["urn:state", "urn:done"]; journey.transitions = ["urn:transition"];
  input["@context"] = [...input["@context"] as string[], edContext("effect")];
  input.nodes.push(
    { "@id": "urn:done", "@type": "State" },
    { "@id": "urn:done-surface", "@type": "Surface", graphNode: "urn:done" },
    { "@id": "urn:done-binding", "@type": "ObservationBinding", observeSurface: "urn:done-surface", observationEvent: "urn:observation-event:presence", expectedMatchCount: 1, locators: ["urn:locator"] },
    { "@id": "urn:command", "@type": "Command" },
    { "@id": "urn:command-surface", "@type": "Surface", graphNode: "urn:command" },
    { "@id": "urn:invoke", "@type": "ObservationEvent" },
    { "@id": "urn:invoke-binding", "@type": "ObservationBinding", observeSurface: "urn:command-surface", observationEvent: "urn:invoke", locators: ["urn:locator"] },
    { "@id": "urn:effect", "@type": "Effect" },
    { "@id": "urn:transition", "@type": "Transition", from: "urn:state", to: "urn:done", command: "urn:command", effect: "urn:effect" }
  );
  const resolved = await resolveUjgJourneyPath(input);
  assert.deepEqual(resolved.steps.map((step) => step.kind), ["state", "required-movement", "state"]);
  const movement = resolved.steps[1];
  assert.equal(movement?.kind, "required-movement");
  if (movement?.kind !== "required-movement") throw new Error("Expected required-movement");
  assert.equal(movement.observation?.surface.id, "urn:command-surface");
  assert.equal(movement.observation?.event.id, "urn:invoke");
  assert.deepEqual(movement.requiredInputModalityProfiles, [], "a Command always requires user interaction");
  assert.equal(movement.transition.id, "urn:transition");
  assert.deepEqual(movement.effects.map((effect) => effect.id), ["urn:effect"]);
  await assert.rejects(compileUjgJourneyPlan(input), /cannot complete without materialisations/);
});

test("a declared TransitionMaterialization lowers to interaction kind input even when its ObservationEvent has no required InputModalityProfiles", async () => {
  const input = structuredClone(document);
  const journey = input.nodes.find((node) => node["@id"] === "urn:journey")!;
  journey.states = ["urn:state", "urn:done"];
  journey.transitions = ["urn:transition"];
  input["@context"] = [...input["@context"] as string[], edContext("operability")];
  input.nodes.push(
    { "@id": "urn:done", "@type": "State" },
    { "@id": "urn:done-surface", "@type": "Surface", graphNode: "urn:done" },
    { "@id": "urn:done-binding", "@type": "ObservationBinding", observeSurface: "urn:done-surface", observationEvent: "urn:observation-event:presence", expectedMatchCount: 1, locators: ["urn:locator"] },
    { "@id": "urn:command", "@type": "Command" },
    { "@id": "urn:command-surface", "@type": "Surface", graphNode: "urn:command" },
    { "@id": "urn:invoke", "@type": "ObservationEvent" },
    { "@id": "urn:invoke-binding", "@type": "ObservationBinding", observeSurface: "urn:command-surface", observationEvent: "urn:invoke", locators: ["urn:locator"] },
    { "@id": "urn:transition", "@type": "Transition", from: "urn:state", to: "urn:done", command: "urn:command" },
    { "@id": "urn:step:activate", "@type": "ActivationStep", stepLocator: "urn:locator" },
    { "@id": "urn:mat:keyboard", "@type": "TransitionMaterialization", materializationTransition: "urn:transition", materializationModality: "ujgobservability:keyboard", materializationSteps: ["urn:step:activate"] }
  );
  const plan = await compileUjgJourneyPlan(input);
  const transition = plan.operations[1];
  assert.equal(transition?.kind, "transition");
  if (transition.kind !== "transition") throw new Error("Expected transition");
  assert.equal(transition.observation?.surface.id, "urn:command-surface");
  assert.equal(transition.observation?.event.id, "urn:invoke");
  assert.equal(transition.interaction.kind, "input");
  assert.deepEqual(transition.interaction.requiredInputModalityProfiles, []);
  assert.deepEqual(transition.interaction.materializations.map((item) => item.id), ["urn:mat:keyboard"]);
});

test("an AdjacentTransition always takes user interaction, and a commandless Transition stays unsupported", async () => {
  const withCommandlessTransition = structuredClone(document);
  const commandlessJourney = withCommandlessTransition.nodes.find((node) => node["@id"] === "urn:journey")!;
  commandlessJourney.states = ["urn:state", "urn:done"];
  commandlessJourney.transitions = ["urn:transition"];
  withCommandlessTransition["@context"] = [...withCommandlessTransition["@context"] as string[], edContext("operability")];
  withCommandlessTransition.nodes.push(
    { "@id": "urn:done", "@type": "State" },
    { "@id": "urn:done-surface", "@type": "Surface", graphNode: "urn:done" },
    { "@id": "urn:done-binding", "@type": "ObservationBinding", observeSurface: "urn:done-surface", observationEvent: "urn:observation-event:presence", expectedMatchCount: 1, locators: ["urn:locator"] },
    { "@id": "urn:transition", "@type": "Transition", from: "urn:state", to: "urn:done" },
    { "@id": "urn:step:move", "@type": "MoveStep", stepMoveKind: "ujgoperability:nextStop" },
    { "@id": "urn:mat:keyboard", "@type": "TransitionMaterialization", materializationTransition: "urn:transition", materializationModality: "ujgobservability:keyboard", materializationSteps: ["urn:step:move"] }
  );
  await assert.rejects(compileUjgJourneyPlan(withCommandlessTransition), /unsupported-feature.*Command Surface|Command/i);

  const withAdjacent = structuredClone(document);
  const adjacentJourney = withAdjacent.nodes.find((node) => node["@id"] === "urn:journey")!;
  adjacentJourney.states = ["urn:state", "urn:page-2"];
  adjacentJourney.transitions = ["urn:adj:pages"];
  withAdjacent["@context"] = [...withAdjacent["@context"] as string[], edContext("operability")];
  withAdjacent.nodes.push(
    { "@id": "urn:page-2", "@type": "State" },
    { "@id": "urn:page-2-surface", "@type": "Surface", graphNode: "urn:page-2" },
    { "@id": "urn:page-2-binding", "@type": "ObservationBinding", observeSurface: "urn:page-2-surface", observationEvent: "urn:observation-event:presence", expectedMatchCount: 1, locators: ["urn:locator"] },
    { "@id": "urn:adj:pages", "@type": "AdjacentTransition", from: "urn:state", to: "urn:page-2" },
    { "@id": "urn:step:move", "@type": "MoveStep", stepMoveKind: "ujgoperability:nextStop" },
    { "@id": "urn:mat:forward", "@type": "TransitionMaterialization", materializationTransition: "urn:adj:pages", materializationDirection: "ujgoperability:forward", materializationModality: "ujgobservability:keyboard", materializationSteps: ["urn:step:move"] }
  );
  const toPage2 = withSelect([{ target: "urn:page-2" }]);
  const plan = await compileUjgJourneyPlan(withAdjacent, toPage2);
  assert.deepEqual(plan.operations.map((operation) => operation.kind), ["state", "transition", "state"]);
  const transition = plan.operations[1];
  assert.ok(transition?.kind === "transition");
  assert.deepEqual([transition.from.id, transition.to.id], ["urn:state", "urn:page-2"]);
  assert.equal("observation" in transition, false);
  assert.deepEqual(transition.effects, []);
  assert.equal(transition.interaction.kind, "input");
  assert.deepEqual(transition.interaction.requiredInputModalityProfiles, []);
  assert.deepEqual(transition.interaction.materializations.map((item) => item.id), ["urn:mat:forward"]);

  const withoutMaterialization = structuredClone(withAdjacent);
  withoutMaterialization.nodes = withoutMaterialization.nodes.filter((node) => node["@id"] !== "urn:mat:forward" && node["@id"] !== "urn:step:move");
  const [, undeclared] = (await resolveUjgJourneyPath(withoutMaterialization, toPage2)).steps;
  assert.equal(undeclared?.kind, "required-movement");
  await assert.rejects(compileUjgJourneyPlan(withoutMaterialization, toPage2), /cannot complete without materialisations/);
});

test("the journey map is projected from the executed JSON-LD: nested journeys, surfaces, phases and steps", async () => {
  const { mkdtemp, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { journeyMeshPlugin } = await import("../src/plugin.js");
  const directory = await mkdtemp(join(tmpdir(), "ujg-view-"));
  const source = join(directory, "journey.jsonld");
  await writeFile(source, JSON.stringify(document));
  const compiler = await journeyMeshPlugin.create(undefined, {} as never, { extensions: {} });
  const view = await compiler.view!(source);
  assert.equal(view?.format, "journey-map");
  const map = view?.document as ReturnType<typeof toJourneyMapDocument>;
  assert.deepEqual(Object.keys(map.states), ["urn:composite"]);
  assert.deepEqual(map.states["urn:composite"], { type: "CompositeState", label: "Composite", subjourney: {
    id: "urn:journey", defaultEntryRef: "urn:entry", entries: { "urn:entry": { stateRef: "urn:state" } },
    states: { "urn:state": { label: "Ready", surface: { id: "urn:surface" } } }
  } });
  assert.deepEqual(map.steps, { "urn:step": { order: 0, compositeStateRef: "urn:composite", phaseRef: "urn:phase:setup" } });
  assert.deepEqual(map.touchpoints, { "urn:touchpoint": { journeyRefs: ["urn:journey"] } });
  assert.deepEqual(map.users, { "urn:persona": { touchpointRefs: ["urn:touchpoint"] } });
  const registry = new Registry(structuredClone(map) as never);
  assert.equal(registry.getRootStartOptions()[0].stateRef, "urn:composite");
  assert.deepEqual(registry.getJourneyProperties("urn:composite").users, [{ id: "urn:persona", label: undefined }]);
  assert.throws(() => toJourneyMapDocument({ ...document, nodes: document.nodes.filter((node) => node["@id"] !== "urn:journey") }), /Missing UJG node urn:journey/);
});

test("ED compilation walks the Scenario and reports a State it cannot observe as unsupported, not invalid", async () => {
  await assert.rejects(compileUjgJourneyPlan(edFixture() as unknown as UjgDocument), /unsupported-feature: occurrence o\d+, checkpoint 0: No state ObservationBinding found for surface urn:surface:start/);
});

test("an ObservableCondition document still requires a Persona/Touchpoint assignment", async () => {
  const base = "https://example.com/ujg/observability/options#";
  const document = await specDocument("observability-example-14.yamlld") as unknown as UjgDocument;
  await assert.rejects(
    compileUjgJourneyPlan(document, { journeyId: `${base}RenameManagement` }),
    /^UjgCompileError: unsupported-feature: No persona\/touchpoint assignment for \S+#FileExperience$/
  );
});
