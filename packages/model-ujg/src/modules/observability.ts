// The Observability domain: how a Surface is recognised, and what a user needs to perceive and operate it.
import type { Extensible, Id, Ids, Labeled, Table } from "./core.js";

export type ModelObservationBinding = Labeled & Readonly<{ surface: Id; event: Id; expectedMatchCount?: number; locators: Ids; instanceResolver?: Id }>;
export type ModelObservationEvent = Labeled & Readonly<{ requiredInputModalityProfiles: Ids }>;
export type ModelInputModalityProfile = Labeled & Readonly<{ modalities: Ids }>;
export type ModelLocator = Labeled & (
  | Readonly<{ kind: "accessible"; role?: string; accessibleName?: Id; accessibleDescription?: Id; features: Ids; relations: Ids; contexts: Ids }>
  | (Readonly<{ kind: "custom" }> & Extensible)
);
export type ModelFeature = Labeled & Readonly<{ name?: string; value?: string }>;
export type ModelInstanceResolver = Labeled & Readonly<{ feature: Id }>;
/** A Condition that holds for a member of `collection` in which every locator matches. */
export type ModelObservableCondition = Labeled & Readonly<{ collection: Id; locators: Ids }>;

export type ObservabilityModel = Readonly<{
  observationBindings: Table<ModelObservationBinding>;
  observationEvents: Table<ModelObservationEvent>;
  inputModalityProfiles: Table<ModelInputModalityProfile>;
  inputModalities: Table<Labeled>;
  locators: Table<ModelLocator>;
  features: Table<ModelFeature>;
  instanceResolvers: Table<ModelInstanceResolver>;
  observableConditions: Table<ModelObservableCondition>;
}>;
