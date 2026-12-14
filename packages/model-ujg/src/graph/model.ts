// The Graph domain: the authored structure of Journeys, their vertices and the transitions between them. What a
// transition is guarded by or produces belongs to the Condition and Effect domains, which name the transition.
import type { Id, Ids, Labeled, Table } from "../modules/core.js";

export type ModelJourney = Labeled & Readonly<{ entries: Ids; defaultEntry?: Id; states: Ids; transitions: Ids; exits: Ids }>;
export type ModelEntry = Labeled & Readonly<{ journey: Id; state: Id }>;
/** A State, CompositeState or JourneyExit; `journey` is the Journey that lists it, when one does. */
export type ModelVertex = Labeled & Readonly<{ journey?: Id }> & (
  | Readonly<{ kind: "state"; toEntryTransitions: Ids }>
  | Readonly<{ kind: "composite"; subjourneys: Ids }>
  | Readonly<{ kind: "exit" }>
);
export type ModelTransition = Labeled & Readonly<{
  kind: "transition" | "adjacent"; from: Id; to: Id; command?: Id; fromExit?: Id; toEntry?: Id;
}>;
/** A transition taken through an entry: offered by the States in `sources`. */
export type ModelEntryTransition = Labeled & Readonly<{
  kind: "composition" | "outgoing" | "invoking"; sources: Ids; toEntry?: Id; entrySelector?: Id; command?: Id;
}>;
export type ModelStateCollection = Labeled & Readonly<{ member: Id; memberTransitions: Ids }>;
export type ModelEntryIndex = Labeled & Readonly<{ entries: Ids }>;
export type ModelEntrySelector = Labeled & Readonly<{ candidateJourneys: Ids }>;

export type GraphModel = Readonly<{
  journeys: Table<ModelJourney>;
  entries: Table<ModelEntry>;
  vertices: Table<ModelVertex>;
  transitions: Table<ModelTransition>;
  /** ED `toEntryTransitions`: CompositionTransition, OutgoingTransition and InvokingTransition. */
  entryTransitions: Table<ModelEntryTransition>;
  stateCollections: Table<ModelStateCollection>;
  commands: Table<Labeled>;
  entryIndexes: Table<ModelEntryIndex>;
  entrySelectors: Table<ModelEntrySelector>;
}>;

/** The CompositeStates that hold `journey` as a child; a root Journey has none. */
export const holdersOf = (model: GraphModel, journey: Id): readonly ModelVertex[] =>
  [...model.vertices.values()].filter((vertex) => vertex.kind === "composite" && vertex.subjourneys.includes(journey));

export const collectionOf = (model: GraphModel, vertex: Id): ModelStateCollection | undefined =>
  [...model.stateCollections.values()].find((collection) => collection.member === vertex);

/** A selected entry obeys the selector's restrictions and the referencing transition's invocation contract. */
export function permitsEntry(model: GraphModel, edge: ModelEntryTransition, entry: Id): boolean {
  const destination = model.entries.get(entry);
  if (!destination) return false;
  if (edge.toEntry !== undefined) return edge.toEntry === entry;
  const selector = model.entrySelectors.get(edge.entrySelector!);
  if (!selector || (selector.candidateJourneys.length && !selector.candidateJourneys.includes(destination.journey))) return false;
  return edge.kind !== "invoking" || model.journeys.get(destination.journey)!.exits.length > 0;
}

/** Structurally permitted entry alternatives, without asserting what any interaction selects. */
export const permittedEntries = (model: GraphModel, edge: ModelEntryTransition): readonly Id[] =>
  [...model.entries.keys()].filter((entry) => permitsEntry(model, edge, entry)).sort();
