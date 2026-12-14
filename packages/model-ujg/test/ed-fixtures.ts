import { readFileSync } from "node:fs";
import type { UjgDocument, UjgNode } from "../src/document.js";
import { readUjgText } from "../src/text.js";
import { parseEdDocument } from "../src/versions/ed/vocabulary.js";

export const edContext = (module: string) => `https://ujg.specs.openuji.org/ed/ns/${module}.context.jsonld`;

type Json = Record<string, unknown>;
export type EdFixture = Json & { nodes: Json[] };

const minimalFixtureText = readFileSync(new URL("./fixtures/ed/executable/minimal.yamlld", import.meta.url), "utf8");

/**
 * The smallest compilable document, parsed afresh per call: Scenario `urn:scenario` compiles to a State, a keyboard
 * materialized transition and a State, in an unowned root CompositeState without an EntryBinding.
 */
export function minimalFixture(): UjgDocument & { nodes: UjgNode[] } {
  return parseEdDocument(readUjgText(minimalFixtureText)) as UjgDocument & { nodes: UjgNode[] };
}

/** A document of a working composition under `examples/`, such as `nextcloud-filesharing/ujg/filesharing.ujg.yamlld`. */
export const exampleDocument = (path: string) => new URL(`../../../examples/${path}`, import.meta.url);

/** A small valid ED document with a composite, a command transition, observation, materialization and a Scenario. */
export function edFixture(): EdFixture {
  return {
    "@context": ["core", "graph", "surface", "observability", "operability", "entry-binding", "scenario"].map(edContext),
    id: "urn:document", type: "UJGDocument", nodes: [
      {
        id: "urn:journey", type: "Journey", defaultEntry: "urn:entry",
        entries: [{ id: "urn:entry", type: "JourneyEntry", state: "urn:composite" }],
        states: [{ id: "urn:composite", type: "CompositeState", label: "Composite", subjourneys: ["urn:child"] }]
      },
      {
        id: "urn:child", type: "Journey", defaultEntry: "urn:child-entry",
        entries: [{ id: "urn:child-entry", type: "JourneyEntry", state: "urn:start" }],
        states: [{ id: "urn:start", type: "State" }, { id: "urn:done", type: "State" }],
        transitions: [{ id: "urn:transition", type: "Transition", from: "urn:start", to: "urn:done", command: "urn:command" }]
      },
      { id: "urn:command", type: "Command" },
      ...["start", "done", "command"].flatMap((name) => [
        { id: `urn:surface:${name}`, type: "Surface", graphNode: `urn:${name}` },
        { id: `urn:binding:${name}`, type: "ObservationBinding", observeSurface: `urn:surface:${name}`, observationEvent: name === "command" ? "urn:invoke" : "urn:presence", expectedMatchCount: 1, locators: ["urn:locator"] }
      ]),
      { id: "urn:presence", type: "ObservationEvent" },
      { id: "urn:invoke", type: "ObservationEvent", requiredInputModalityProfiles: ["urn:profile"] },
      { id: "urn:profile", type: "InputModalityProfile", inputModalities: ["ujgobservability:keyboard"] },
      { id: "urn:locator", type: "AccessibleLocator", role: "tab" },
      { id: "urn:touchpoint", type: "Touchpoint", journeys: ["urn:journey"] },
      { id: "urn:persona", type: "Persona", touchpoints: ["urn:touchpoint"] },
      { id: "urn:entry-binding", type: "EntryBinding", entry: "urn:entry", bindingValue: "application.start" },
      { id: "urn:scenario", type: "Scenario" },
      { id: "urn:step", type: "Step", scenario: "urn:scenario", subject: "urn:composite" },
      { id: "urn:material", type: "TransitionMaterialization", materializationTransition: "urn:transition", materializationModality: "ujgobservability:keyboard", materializationSteps: ["urn:move", "urn:activate"] },
      { id: "urn:move", type: "MoveStep", stepMoveKind: "ujgoperability:nextItem", stepLocator: "urn:locator" },
      { id: "urn:activate", type: "ActivationStep", previousStep: "urn:move", stepLocator: "urn:locator" }
    ]
  };
}

/** The node object with an id anywhere in a document, embedded nodes included. */
export function find(value: unknown, id: string): Json {
  const found = search(value, id);
  if (!found) throw new Error(`No node ${id} in fixture`);
  return found;
}

function search(value: unknown, id: string): Json | undefined {
  if (Array.isArray(value)) return value.map((item) => search(item, id)).find(Boolean);
  if (!value || typeof value !== "object") return undefined;
  const object = value as Json;
  if (object.id === id) return object;
  return Object.values(object).map((item) => search(item, id)).find(Boolean);
}
