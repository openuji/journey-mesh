// Projects a validated UjgModel, a Configuration and one selected movement into finite relations. Structural
// containment (`parentScope`, `at`) and the invocation origin (`invokedFrom`) stay separate relations; none of them is
// a UJG term. Graph classes appear only as the relation a declared edge is projected into, or as `entryTransition` data.
import type { UjgModel } from "../../src/model/model.js";
import type { Configuration } from "../../src/semantics/configuration.js";
import { none, type Selection, type Tuple } from "./delta.js";

/** Static Graph relations: the one source of their names and columns. */
export const graphRelations = {
  journeyEntry: ["entry", "journey", "state"],
  vertexKind: ["vertex", "kind"],
  ownedExit: ["journey", "exit"],
  localTransition: ["journey", "edge", "from", "to"],
  /** A declared local Transition of a Journey into one of its own exits: what completes an invocation. */
  exitTransition: ["journey", "edge", "from", "exit"],
  adjacentTransition: ["journey", "edge", "from", "to"],
  fromExit: ["edge", "exit"],
  /** A declared local Transition from a CompositeState naming the exit its child reaches: an exit continuation (spec 109). */
  exitContinuation: ["journey", "edge", "composite", "exit", "to"],
  toEntry: ["edge", "entry"],
  command: ["edge", "command"],
  condition: ["edge", "condition"],
  effect: ["edge", "effect"],
  offers: ["state", "edge"],
  entryTransition: ["edge", "kind"],
  memberTransition: ["state", "edge"],
  materialization: ["edge", "direction", "state"]
} as const satisfies Record<string, readonly string[]>;

/** Runtime occurrence relations and the selected movement. */
export const runtimeRelations = {
  journeyOcc: ["occurrence", "journey"],
  at: ["occurrence", "vertex", "vertexOccurrence"],
  exited: ["occurrence"],
  parentScope: ["occurrence", "scope"],
  compositeOcc: ["scope", "composite"],
  invokedFrom: ["occurrence", "edge", "source"],
  selected: ["edge", "source"],
  crossing: ["direction"]
} as const satisfies Record<string, readonly string[]>;

export type GraphRelation = keyof typeof graphRelations;
export type RuntimeRelation = keyof typeof runtimeRelations;

/** Relations that classify a movement by its Graph construct: construct rules and binding restrictions read them, shared rules never. */
export const constructRelations = [
  "localTransition", "adjacentTransition", "entryTransition", "memberTransition", "offers", "crossing"
] as const satisfies readonly (GraphRelation | RuntimeRelation)[];
export type Relations = ReadonlyMap<string, readonly Tuple[]>;

const optional = (edge: string, value: string | undefined): Tuple[] => (value === undefined ? [] : [[edge, value]]);

function localFacts(model: UjgModel): Partial<Record<GraphRelation, Tuple[]>> {
  const journeys = [...model.journeys.values()];
  const local = journeys.flatMap((journey) => journey.transitions.map((id) => [journey, model.transitions.get(id)!] as const));
  return {
    ownedExit: journeys.flatMap((journey) => journey.exits.map((exit) => [journey.id, exit])),
    localTransition: local.filter(([, edge]) => edge.kind === "transition").map(([journey, edge]) => [journey.id, edge.id, edge.from, edge.to]),
    exitTransition: local.filter(([journey, edge]) => edge.kind === "transition" && journey.exits.includes(edge.to)).map(([journey, edge]) => [journey.id, edge.id, edge.from, edge.to]),
    adjacentTransition: local.filter(([, edge]) => edge.kind === "adjacent").map(([journey, edge]) => [journey.id, edge.id, edge.from, edge.to]),
    fromExit: [...model.transitions.values()].flatMap((edge) => optional(edge.id, edge.fromExit)),
    exitContinuation: local.filter(([, edge]) => edge.kind === "transition" && edge.fromExit !== undefined).map(([journey, edge]) => [journey.id, edge.id, edge.from, edge.fromExit!, edge.to])
  };
}

function edgeFacts(model: UjgModel): Partial<Record<GraphRelation, Tuple[]>> {
  const edges = [...model.transitions.values(), ...model.entryTransitions.values()];
  const vertices = [...model.vertices.values()];
  return {
    journeyEntry: [...model.entries.values()].map((entry) => [entry.id, entry.journey, entry.state]),
    vertexKind: vertices.map((vertex) => [vertex.id, vertex.kind]),
    offers: vertices.flatMap((vertex) => (vertex.kind === "state" ? vertex.toEntryTransitions.map((edge) => [vertex.id, edge]) : [])),
    toEntry: edges.flatMap((edge) => optional(edge.id, edge.toEntry)),
    command: edges.flatMap((edge) => optional(edge.id, edge.command)),
    condition: edges.flatMap((edge) => optional(edge.id, edge.condition)),
    effect: edges.flatMap((edge) => optional(edge.id, edge.effect)),
    entryTransition: [...model.entryTransitions.values()].map((edge) => [edge.id, edge.kind]),
    memberTransition: [...model.stateCollections.values()].flatMap((collection) => collection.memberTransitions.map((edge) => [collection.member, edge])),
    materialization: [...model.materializations.values()].flatMap((item) =>
      (item.direction ? [[item.transition, item.direction.slice("operability:".length), item.sourceState ?? none]] : []))
  };
}

function graphFacts(model: UjgModel): Record<GraphRelation, Tuple[]> {
  const facts: Partial<Record<GraphRelation, Tuple[]>> = { ...localFacts(model), ...edgeFacts(model) };
  return Object.fromEntries(Object.keys(graphRelations).map((name) => [name, facts[name as GraphRelation]!])) as Record<GraphRelation, Tuple[]>;
}

const graphCache = new WeakMap<UjgModel, Record<GraphRelation, Tuple[]>>();

/** The static Graph relations of a model, projected once per model. */
export function graphOf(model: UjgModel): Readonly<Record<GraphRelation, readonly Tuple[]>> {
  if (!graphCache.has(model)) graphCache.set(model, graphFacts(model));
  return graphCache.get(model)!;
}

export function runtimeOf(configuration: Configuration, selection: Selection): Record<RuntimeRelation, Tuple[]> {
  const journeys = [...configuration.journeys.values()];
  return {
    journeyOcc: journeys.map((item) => [item.id, item.journey]),
    at: journeys.map((item) => [item.id, item.vertex, item.vertexOccurrence]),
    exited: journeys.filter((item) => item.status === "exited").map((item) => [item.id]),
    parentScope: journeys.flatMap((item) => (item.parentScope === undefined ? [] : [[item.id, item.parentScope]])),
    compositeOcc: [...configuration.composites.values()].map((item) => [item.id, item.composite]),
    invokedFrom: journeys.flatMap((item) => (item.invokedFrom ? [[item.id, item.invokedFrom.edge, item.invokedFrom.source]] : [])),
    selected: [[selection.edge, selection.source]],
    crossing: selection.direction ? [[selection.direction]] : []
  };
}

/** Every finite relation for one (configuration, selected movement). */
export const project = (model: UjgModel, configuration: Configuration, selection: Selection): Relations =>
  new Map<string, readonly Tuple[]>([...Object.entries(graphOf(model)), ...Object.entries(runtimeOf(configuration, selection))]);
