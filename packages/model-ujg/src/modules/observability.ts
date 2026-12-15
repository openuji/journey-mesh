// The Observability domain: how a Surface is recognised, and what a user needs to perceive and operate it.
import type { Extensible, Id, Ids, Labeled, Table } from "./core.js";
import { snapshot, unsupported } from "../errors.js";
import { indexBy, validateCollectionScope, validateMember } from "../graph/concrete.js";
import type { GraphModel } from "../graph/model.js";
import { sameScope, scopeKey, type ConcreteMember, type ConcreteScope } from "../graph/position.js";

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

/** Evaluated locator matches within each recognized member; missing entries remain unknown. */
export type RecognizedCollection = Readonly<{
  collection: Id;
  scope: ConcreteScope;
  complete?: boolean;
  members: readonly Readonly<{ key: string; matches: Readonly<Record<Id, boolean>> }>[];
}>;
export type Recognition = readonly RecognizedCollection[];

export function recognitionInformation(graph: GraphModel, model: ObservabilityModel, input: Recognition = []): Recognition {
  for (const item of input) {
    validateCollectionScope(graph, item.collection, item.scope);
    if (item.complete !== undefined && typeof item.complete !== "boolean") unsupported("Recognition completeness must be a boolean");
    indexBy(item.members, ({ key }) => key, "recognized member");
    for (const member of item.members) {
      validateMember(graph, { collection: item.collection, scope: item.scope, key: member.key });
      for (const [locator, match] of Object.entries(member.matches)) {
        if (!model.locators.has(locator)) unsupported(`Recognition names unknown locator ${locator}`);
        if (typeof match !== "boolean") unsupported(`Recognition match ${locator} must be a boolean`);
      }
    }
  }
  indexBy(input, (item) => JSON.stringify([item.collection, scopeKey(item.scope)]), "recognition");
  return snapshot(input);
}

const recognizedIn = (recognition: Recognition, collection: Id, scope: ConcreteScope) => recognition.find((item) => item.collection === collection && sameScope(item.scope, scope));

/** Conjunctive recognition at one exact scoped member: a mismatch is conclusive, missing information is not. */
export function memberSatisfaction(recognition: Recognition, member: ConcreteMember | undefined, locators: readonly Id[]): boolean | undefined {
  if (!member) return undefined;
  const collection = recognizedIn(recognition, member.collection, member.scope);
  const recognized = collection?.members.find((item) => item.key === member.key);
  if (!recognized) return collection?.complete ? false : undefined;
  return locatorSatisfaction(recognized.matches, locators);
}

function locatorSatisfaction(evidence: Readonly<Record<Id, boolean>>, locators: readonly Id[]): boolean | undefined {
  const matches = locators.map((locator) => evidence[locator]);
  if (matches.includes(false)) return false;
  return matches.every((match) => match === true) ? true : undefined;
}

/** What recognition makes of the members that satisfy some locators: absence and uniqueness need a complete recognition. */
export type Qualification = Readonly<{
  /** `unknown`: nothing was recognized there. `incomplete`: members may be missing, so neither absence nor uniqueness is established. */
  status: "unknown" | "incomplete" | "complete";
  members: readonly ConcreteMember[];
  /** How many members were recognized, qualifying or not. */
  recognized: number;
}>;

export function qualifyingMembers(recognition: Recognition, collection: Id, scope: ConcreteScope, locators: readonly Id[]): Qualification {
  const found = recognizedIn(recognition, collection, scope);
  if (!found) return { status: "unknown", members: [], recognized: 0 };
  const members = found.members.filter((member) => locatorSatisfaction(member.matches, locators) === true).map(({ key }) => ({ collection, scope, key }));
  return { status: found.complete ? "complete" : "incomplete", members, recognized: found.members.length };
}
