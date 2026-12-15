// Adds what lowering needs to a semantic fixture: a Surface and a presence ObservationBinding for each State, and a
// Surface with a keyboard activation binding for each Command. Also reads back what a lowered plan performs.
import { readFile } from "node:fs/promises";

import type { JourneyPlan, TransitionPlanOperation } from "@journey-mesh/execution-model";
import type { RequiredMovement, ResolvedStep } from "@journey-mesh/plugin";

import { readUjgText } from "../../src/text.js";

type Json = Record<string, unknown>;
export type JsonDocument = Json & { "@context": string[]; nodes: Json[] };

const context = (module: string) => `https://ujg.specs.openuji.org/ed/ns/${module}.context.jsonld`;

function ids(value: unknown, type: string): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => ids(item, type));
  if (!value || typeof value !== "object") return [];
  const node = value as Json;
  return [...(node.type === type ? [node.id as string] : []), ...Object.values(node).flatMap((item) => ids(item, type))];
}

function commandTransitions(value: unknown): readonly { id: string; command: string }[] {
  if (Array.isArray(value)) return value.flatMap(commandTransitions);
  if (!value || typeof value !== "object") return [];
  const node = value as Json;
  const own = typeof node.id === "string" && typeof node.command === "string" ? [{ id: node.id, command: node.command }] : [];
  return [...own, ...Object.values(node).flatMap(commandTransitions)];
}

function materialisedTransitions(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(materialisedTransitions);
  if (!value || typeof value !== "object") return [];
  const node = value as Json;
  const own = typeof node.materializationTransition === "string" ? [node.materializationTransition] : [];
  return [...own, ...Object.values(node).flatMap(materialisedTransitions)];
}

const binding = (graphNode: string, event: string): Json[] => [
  { id: `${graphNode}#surface`, type: "Surface", graphNode },
  { id: `${graphNode}#binding`, type: "ObservationBinding", observeSurface: `${graphNode}#surface`, observationEvent: event, expectedMatchCount: 1, locators: [`${graphNode}#locator`] },
  { id: `${graphNode}#locator`, type: "AccessibleLocator", role: "region" }
];

export function observable(document: JsonDocument): JsonDocument {
  const existing = new Set(materialisedTransitions(document.nodes));
  const defaultMats = commandTransitions(document.nodes)
    .filter(({ id }) => !existing.has(id))
    .flatMap(({ id, command }) => [
      { id: `${id}#mat`, type: "TransitionMaterialization", materializationTransition: id, materializationModality: "ujgobservability:keyboard", materializationSteps: [`${id}#mat:activate`] },
      { id: `${id}#mat:activate`, type: "ActivationStep", stepLocator: `${command}#locator` }
    ]);
  const contexts = [...new Set([...document["@context"], context("surface"), context("observability"), ...(defaultMats.length ? [context("operability")] : [])])];
  return {
    ...document,
    "@context": contexts,
    nodes: [
      ...document.nodes,
      { id: "urn:observation-event:presence", type: "ObservationEvent" },
      { id: "urn:observation-event:activate", type: "ObservationEvent", requiredInputModalityProfiles: ["urn:keyboard-profile"] },
      { id: "urn:keyboard-profile", type: "InputModalityProfile", inputModalities: ["ujgobservability:keyboard"] },
      ...ids(document.nodes, "State").flatMap((state) => binding(state, "urn:observation-event:presence")),
      ...ids(document.nodes, "Command").flatMap((command) => binding(command, "urn:observation-event:activate")),
      ...defaultMats
    ]
  };
}

/** A keyboard materialization of `transition` from `state`, activating what `observable` gives `command`. */
export const activationFrom = (id: string, transition: string, state: string, command: string): Json[] => [
  { id, type: "TransitionMaterialization", materializationTransition: transition, materializationModality: "ujgobservability:keyboard", materializationSourceState: state, materializationSteps: [`${id}:activate`] },
  { id: `${id}:activate`, type: "ActivationStep", stepLocator: `${command}#locator` }
];

export const materializationsOf = ({ interaction }: TransitionPlanOperation) => interaction.kind === "input" ? interaction.materializations.map((item) => item.id) : [];

/** A lowered step that takes user interaction. */
export function movementOf(step: ResolvedStep): RequiredMovement {
  if (step.kind !== "required-movement") throw new Error(`${step.id} takes no user interaction`);
  return step;
}

/** The input materializations and the Effects with which the plan performs the movement `edge`. */
export function performedWith(plan: JourneyPlan, edge: string) {
  const operation = plan.operations.find((item): item is TransitionPlanOperation => item.kind === "transition" && item.transition.id === edge)!;
  return [materializationsOf(operation), operation.effects.map((effect) => effect.id)];
}

/** Adds one Persona on one Touchpoint that names `journey`, so a semantic fixture can be compiled and replayed. */
export function withActor(document: JsonDocument, journey: string): JsonDocument {
  const contexts = document["@context"].includes(context("surface")) ? document["@context"] : [...document["@context"], context("surface")];
  return {
    ...document, "@context": contexts,
    nodes: [...document.nodes, { id: "urn:tp:test", type: "Touchpoint", journeys: [journey] }, { id: "urn:p:tester", type: "Persona", touchpoints: ["urn:tp:test"] }]
  };
}

/** The session `withActor` adds. */
export const tester = Object.freeze({ personaId: "urn:p:tester", touchpointId: "urn:tp:test" });

export const readFixture = async (url: URL) => readUjgText(await readFile(url, "utf8")) as JsonDocument;
