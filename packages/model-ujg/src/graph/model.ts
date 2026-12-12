/** Structural Graph definitions, shared by every concrete occurrence. References to other modules are opaque IDs. */
export type Id = string;
export type Labeled = Readonly<{ id: Id; label?: string }>;
export type Ids = readonly Id[];
export type Table<T> = ReadonlyMap<Id, T>;

export type ModelJourney = Labeled & Readonly<{ entries: Ids; defaultEntry?: Id; states: Ids; transitions: Ids; exits: Ids }>;
export type ModelEntry = Labeled & Readonly<{ journey: Id; state: Id }>;
/** A State, CompositeState or JourneyExit; `journey` is the Journey that lists it, when one does. */
export type ModelVertex = Labeled & Readonly<{ journey?: Id }> & (
  | Readonly<{ kind: "state"; toEntryTransitions: Ids }>
  | Readonly<{ kind: "composite"; subjourneys: Ids }>
  | Readonly<{ kind: "exit" }>
);
export type ModelTransition = Labeled & Readonly<{
  kind: "transition" | "adjacent"; from: Id; to: Id; command?: Id; condition?: Id; effect?: Id; fromExit?: Id; toEntry?: Id;
}>;
/** A transition taken through an entry: offered by the States in `sources`. */
export type ModelEntryTransition = Labeled & Readonly<{
  kind: "composition" | "outgoing" | "invoking"; sources: Ids; toEntry?: Id; entrySelector?: Id; command?: Id; condition?: Id; effect?: Id;
}>;
export type ModelStateCollection = Labeled & Readonly<{ member: Id; memberTransitions: Ids }>;

export type ModelEntryIndex = Labeled & Readonly<{ entries: Ids }>;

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
}>;
