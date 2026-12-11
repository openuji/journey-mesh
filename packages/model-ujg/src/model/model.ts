// The typed, resolved form of a validated document graph. Below this boundary no code reads raw JSON-LD: every
// reference is an IRI into one of these maps, and every set is a sorted array.
import type { Crossing, MaterializationDirection } from "./local-edges.js";

export type Id = string;
type Labeled = Readonly<{ id: Id; label?: string }>;
type Extensible = Readonly<{ extensions?: Readonly<Record<string, unknown>> }>;
type Ids = readonly Id[];

export type ModelJourney = Labeled & Readonly<{ entries: Ids; defaultEntry?: Id; states: Ids; transitions: Ids; exits: Ids }>;
export type ModelEntry = Labeled & Readonly<{ journey: Id; state: Id }>;
/** A State, CompositeState or JourneyExit; `journey` is the Journey that lists it, when one does. */
export type ModelVertex = Labeled & Readonly<{ journey?: Id }> & (
  | Readonly<{ kind: "state"; toEntryTransitions: Ids }>
  | Readonly<{ kind: "composite"; subjourneys: Ids }>
  | Readonly<{ kind: "exit" }>
);
export type ModelTransition = Labeled & Readonly<{
  from: Id; to: Id; command?: Id; condition?: Id; effect?: Id; fromExit?: Id; toEntry?: Id;
}> & (Readonly<{ kind: "transition" }> | Readonly<{ kind: "adjacent"; crossings: readonly Crossing[] }>);
/** A transition taken through an entry: offered by the States in `sources`. */
export type ModelEntryTransition = Labeled & Readonly<{
  kind: "composition" | "outgoing" | "invoking"; sources: Ids; toEntry?: Id; entrySelector?: Id; command?: Id; condition?: Id; effect?: Id;
}>;
export type ModelStateCollection = Labeled & Readonly<{ member: Id; memberTransitions: Ids }>;

/** A Scenario with its Steps in `previous` order. */
export type ModelScenario = Labeled & Readonly<{ steps: Ids }>;
export type ModelStep = Labeled & Readonly<{ scenario: Id; subject: Id; subjectKind: "composite" | "scenario"; conditions: Ids }>;
export type ModelConditionSet = Labeled & Readonly<{ transitions: Ids }>;

export type ModelPersona = Labeled & Readonly<{ touchpoints: Ids }>;
export type ModelTouchpoint = Labeled & Readonly<{ journeys: Ids; channel?: string }>;
export type ModelSurface = Labeled & Readonly<{ graphNode: Id }>;
export type ModelObservationBinding = Labeled & Readonly<{ surface: Id; event: Id; expectedMatchCount?: number; locators: Ids; instanceResolver?: Id }>;
export type ModelObservationEvent = Labeled & Readonly<{ requiredInputModalityProfiles: Ids }>;
export type ModelInputModalityProfile = Labeled & Readonly<{ modalities: Ids }>;
export type ModelLocator = Labeled & (
  | Readonly<{ kind: "accessible"; role?: string; accessibleName?: Id; accessibleDescription?: Id; features: Ids; relations: Ids; contexts: Ids }>
  | (Readonly<{ kind: "custom" }> & Extensible)
);
export type ModelFeature = Labeled & Readonly<{ name?: string; value?: string }>;
export type ModelInstanceResolver = Labeled & Readonly<{ feature: Id }>;
export type ModelEntryBinding = Labeled & Readonly<{ entry: Id; value: string }>;

/** A TransitionMaterialization with its steps in `previousStep` order. */
export type ModelMaterialization = Labeled & Extensible & Readonly<{
  transition: Id; modality: Id; steps: Ids; startLocator?: Id; sourceState?: Id; direction?: MaterializationDirection;
}>;
export type ModelMaterializationStep = Labeled & Extensible & Readonly<{ kind: "move" | "activation" | "shortcut"; previous?: Id; locator?: Id; moveKind?: Id }>;
export type ModelMoveKind = Labeled & Readonly<{ kind: "focus" | "move" }>;

export type ModelEffect = Labeled & Readonly<{ produced: Ids; consumed: Ids }>;
export type ModelArtifact = Labeled & Readonly<{ name?: Id; sourceTouchpoint?: Id; targetTouchpoints: Ids }>;
export type ModelMessageMeta = Labeled & Readonly<{ defaultLocale?: Id }>;
export type ModelMessage = Labeled & Readonly<{ meta?: Id; locale?: Id; value?: string }>;
export type ModelLocale = Labeled & Readonly<{ code?: string }>;
export type ModelEntryIndex = Labeled & Readonly<{ entries: Ids }>;

type Table<T> = ReadonlyMap<Id, T>;
export type UjgModel = Readonly<{
  documentId: Id;
  specVersion: string;
  journeys: Table<ModelJourney>;
  entries: Table<ModelEntry>;
  vertices: Table<ModelVertex>;
  transitions: Table<ModelTransition>;
  /** ED `toEntryTransitions`: CompositionTransition, OutgoingTransition and InvokingTransition. */
  entryTransitions: Table<ModelEntryTransition>;
  stateCollections: Table<ModelStateCollection>;
  commands: Table<Labeled>;
  scenarios: Table<ModelScenario>;
  steps: Table<ModelStep>;
  conditions: Table<Labeled>;
  conditionSets: Table<ModelConditionSet>;
  personas: Table<ModelPersona>;
  touchpoints: Table<ModelTouchpoint>;
  surfaces: Table<ModelSurface>;
  observationBindings: Table<ModelObservationBinding>;
  observationEvents: Table<ModelObservationEvent>;
  inputModalityProfiles: Table<ModelInputModalityProfile>;
  inputModalities: Table<Labeled>;
  locators: Table<ModelLocator>;
  features: Table<ModelFeature>;
  instanceResolvers: Table<ModelInstanceResolver>;
  entryBindings: Table<ModelEntryBinding>;
  materializations: Table<ModelMaterialization>;
  materializationSteps: Table<ModelMaterializationStep>;
  moveKinds: Table<ModelMoveKind>;
  effects: Table<ModelEffect>;
  /** Every EffectResource; `artifacts` holds the ones that are also Artifacts. */
  effectResources: Table<Labeled>;
  artifacts: Table<ModelArtifact>;
  messageMetas: Table<ModelMessageMeta>;
  messages: Table<ModelMessage>;
  locales: Table<ModelLocale>;
  entryIndexes: Table<ModelEntryIndex>;
  /** Source documents of each node, for provenance. */
  nodeSources: Readonly<Record<Id, readonly string[]>>;
}>;

export type MaterializationQuery = Readonly<{
  direction?: ModelMaterialization["direction"];
  sourceStates?: readonly Id[];
}>;

/**
 * Declared TransitionMaterializations matching `transition`, optional crossing `direction`, and active `sourceStates`.
 * Fails closed: when `sourceStates` is absent, source-specific materializations never match.
 */
export function matchingMaterializations(
  model: UjgModel,
  transition: Id,
  query: MaterializationQuery = {}
): readonly ModelMaterialization[] {
  return [...model.materializations.values()].filter((item) =>
    item.transition === transition
    && item.direction === query.direction
    && (item.sourceState === undefined || (query.sourceStates !== undefined && query.sourceStates.includes(item.sourceState)))
  );
}
