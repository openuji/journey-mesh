// The Observability domain: how a Surface is recognised, and what a user needs to perceive and operate it.
import type { Extensible, Id, Ids, Labeled, Table } from "./core.js";
import { snapshot, unsupported } from "../errors.js";
import { indexBy, validateCollectionScope, validateMember } from "../graph/concrete.js";
import type { GraphModel } from "../graph/model.js";
import { enclosingMembers, sameScope, scopeKey, type ConcreteMember, type ConcreteScope } from "../graph/position.js";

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

/** How a recognized member is found among its siblings: a locator the model declares, or the role and name an executor read from it. */
export type MemberLocator =
  | Readonly<{ declared: Id }>
  | Readonly<{ role: string; accessibleName?: string; features: Readonly<Record<string, string>> }>;

/**
 * A locator inside the members around it, as a CustomLocator of the binding's own declares it where `contextLocators`
 * cannot: they range over AccessibleLocators only. `within` holds the IRIs of the locators of the members around the
 * one that `locator` names, outermost first. Executors never see it: it resolves to that locator, with those contexts.
 */
export type ScopedLocator = Readonly<{ within: Ids; locator: Id }>;
export const scopedLocatorExtension = "urn:openuji:journey-mesh:scope";

/** The IRI of a locator in the place it is found: the same member inside another member is another locator, and inside none it is the locator itself. */
export const scopedLocatorIri = ({ within, locator }: ScopedLocator): Id =>
  within.length ? `urn:journey-mesh:scope:${[...within, locator].map(encodeURIComponent).join(":")}` : locator;

/** Evaluated locator matches within each recognized member; missing entries remain unknown. `locator` finds the member, for what executes inside it. */
export type RecognizedCollection = Readonly<{
  collection: Id;
  scope: ConcreteScope;
  complete?: boolean;
  members: readonly Readonly<{ key: string; matches: Readonly<Record<Id, boolean>>; locator?: MemberLocator }>[];
}>;
export type Recognition = readonly RecognizedCollection[];

function validateMemberLocator(model: ObservabilityModel, locator: MemberLocator): void {
  if ("declared" in locator) {
    if (!model.locators.has(locator.declared)) unsupported(`Recognition names unknown locator ${locator.declared}`);
    return;
  }
  const { role, accessibleName, features } = locator;
  if (typeof role !== "string" || !role) unsupported("A recognized member locator must name a role");
  if (accessibleName !== undefined && typeof accessibleName !== "string") unsupported("A recognized member locator name must be text");
  if (!features || typeof features !== "object" || Object.values(features).some((value) => typeof value !== "string")) unsupported("A recognized member locator's features must map names to text");
}

export function recognitionInformation(graph: GraphModel, model: ObservabilityModel, input: Recognition = []): Recognition {
  for (const item of input) {
    validateCollectionScope(graph, item.collection, item.scope);
    if (item.complete !== undefined && typeof item.complete !== "boolean") unsupported("Recognition completeness must be a boolean");
    indexBy(item.members, ({ key }) => key, "recognized member");
    for (const member of item.members) {
      validateMember(graph, { collection: item.collection, scope: item.scope, key: member.key });
      if (member.locator !== undefined) validateMemberLocator(model, member.locator);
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

/** A recognized member, with how it is found. */
export type LocatedMember = Readonly<{ member: ConcreteMember; locator: MemberLocator }>;

function locatedMember(recognition: Recognition, member: ConcreteMember): LocatedMember {
  const locator = recognizedIn(recognition, member.collection, member.scope)?.members.find((item) => item.key === member.key)?.locator;
  return locator ? { member, locator } : unsupported(`Member ${member.key} of ${member.collection} was recognized with no locator, so nothing can be observed in it or at it`);
}

/** The part of a scope where the Journey that holds a stay begins: the last one that was invoked, which does not lie in the members of what invoked it. */
export const startOf = (graph: GraphModel, scope: ConcreteScope): number =>
  scope.reduce((start, { via }, index) => via !== undefined && graph.entryTransitions.get(via)?.kind === "invoking" ? index : start, 0);

/** How the members around a stay are found, outermost first, and how the member it is at is: all of them have to have been recognized. */
export const locatedAround = (graph: GraphModel, recognition: Recognition, scope: ConcreteScope, member?: ConcreteMember): Readonly<{ enclosing: readonly LocatedMember[]; own?: LocatedMember }> =>
  ({ enclosing: enclosingMembers(scope, startOf(graph, scope)).map((item) => locatedMember(recognition, item)), ...(member ? { own: locatedMember(recognition, member) } : {}) });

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
