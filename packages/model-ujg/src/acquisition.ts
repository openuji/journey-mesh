// What a page showed, as the representation a resolution goes on with. Recognition is evidence of what is there, and is
// kept as it was found: the structure it gives rise to is added next to what was expected, never over it, and anything
// that disagrees is refused here, so that no movement depends on it. Nothing here reads or drives an application.
import { canonicalJson } from "@journey-mesh/core";
import type { DerivedLocator, Integrated, RecognizedMembers, RecognizedSelection } from "@journey-mesh/plugin";

import { unsupported } from "./errors.js";
import { selectableEntries, type ArrivalMembers, type ExpectedMovement } from "./graph/concrete.js";
import type { ConcreteMember } from "./graph/position.js";
import { sameScope } from "./graph/position.js";
import type { UjgModel } from "./model/model.js";
import type { Id } from "./modules/core.js";
import { entryBindingsOf } from "./modules/entry-binding.js";
import type { RecognizedCollection } from "./modules/observability.js";
import { describeFrontier } from "./planner/frontier.js";
import type { ConcreteFrontier } from "./planner/resolver.js";
import { representationInformation, type RepresentationInput } from "./representation.js";

type Gap = Exclude<ConcreteFrontier, { kind: "selection" }>;
type Selection = Extract<ConcreteFrontier, { kind: "selection" }>;

/** How a member is named among its siblings: the locator the model declares for it, or else its accessible name. */
const keyOf = (locator: DerivedLocator): string => "declared" in locator ? locator.declared : locator.accessibleName ?? "";

function keyed(gap: Gap, { members }: RecognizedMembers): RecognizedCollection["members"] {
  const found = members.map(({ locator, matches }) => ({ key: keyOf(locator), matches, locator }));
  if (found.some(({ key }) => !key) || new Set(found.map(({ key }) => key)).size !== found.length) {
    unsupported(`The members of ${describeFrontier(gap)} cannot be told apart: each needs a locator the model declares or an accessible name, and no two may have the same`);
  }
  return found;
}

/** Added to what is held, unless it is held already: whatever contradicts it is for the structure's own validation to refuse. */
const added = <T>(held: readonly T[] = [], found: readonly T[]): readonly T[] => [...held, ...found.filter((item) => !held.some((other) => canonicalJson(other) === canonicalJson(item)))];

/**
 * The names of the member AdjacentTransitions that are the order in which a page shows the members of a collection. A
 * name the model does not declare is about another model, whereas one that it declares as anything else is refused.
 */
export type ReadingOrder = readonly Id[];

function requireReadingOrder({ graph }: UjgModel, readingOrder: ReadingOrder): void {
  for (const id of readingOrder) {
    const declared = graph.transitions.get(id);
    if (declared && (declared.kind !== "adjacent" || ![...graph.stateCollections.values()].some(({ memberTransitions }) => memberTransitions.includes(id)))) {
      unsupported(`${id} is named as a reading order, but is not an AdjacentTransition that a collection declares`);
    }
  }
}

/**
 * The order of the members, where the one AdjacentTransition of the collection that the configuration names as reading
 * order says forward is the order the page showed them in, and the page showed every member. Nothing is made of the
 * layout of the page, or of how many AdjacentTransitions a collection declares, without that name.
 */
function adjacency(model: UjgModel, { collection, scope }: Gap, complete: boolean, members: readonly ConcreteMember[], readingOrder: ReadingOrder): readonly ExpectedMovement[] {
  const { memberTransitions, member } = model.graph.stateCollections.get(collection)!;
  const named = memberTransitions.filter((id) => readingOrder.includes(id));
  if (named.length > 1) unsupported(`${collection} has more than one AdjacentTransition named as its reading order: ${named.join(", ")}`);
  const [transition] = named;
  if (!complete || transition === undefined) return [];
  return members.flatMap((at, index) => (["forward", "backward"] as const).map((direction) => {
    const next = members[index + (direction === "forward" ? 1 : -1)];
    return { source: { scope, vertex: member, member: at.key }, transition, direction, destinations: next ? [next] : [] };
  }));
}

/**
 * What a gap needs of a collection that was recognized empty, which only a complete recognition says. No member is there to
 * be arrived at, entered or required, and a path that needs one is contradicted by the page, which is not the same as a
 * page that shows nothing of it: that was not recognized, and says nothing.
 */
function requireMembers(gap: Gap, { members, complete }: RecognizedMembers): void {
  if (members.length || !complete) return;
  const empty = `${describeFrontier(gap)} was recognized empty`;
  if (gap.kind === "arrival") unsupported(`${empty}, which contradicts the arrival at one of its members that an entry into it makes`);
  unsupported(`${empty}: no qualifying member (empty)`);
}

/** What the page's structure gives rise to for this gap: the member a user arrives at, or the members a movement can enter. */
function structureFor(gap: Gap, members: readonly ConcreteMember[], arrival: RecognizedMembers["arrival"]): NonNullable<RepresentationInput["structure"]> {
  if (gap.kind === "objective") return {};
  if (gap.kind === "entering") return { movements: [{ source: gap.source, transition: gap.transition, ...(gap.direction ? { direction: gap.direction } : {}), destinations: members }] };
  const intended = arrival && members[arrival.intended];
  if (!intended) return unsupported(`Nothing says which member of ${describeFrontier(gap)} a user is meant to arrive at`);
  return { arrivals: [{ entry: gap.entry, scope: gap.scope, members: [intended] }] };
}

/** Where focus is, if it is not where the user is meant to arrive: a difference to be seen, never one to be resolved by either. */
function mismatchOf(members: RecognizedCollection["members"], arrival: RecognizedMembers["arrival"]): string | undefined {
  if (!arrival || arrival.focused === arrival.intended) return undefined;
  const at = arrival.focused === undefined ? "no member holds focus" : `focus is at ${members[arrival.focused]?.key}`;
  return `${at}, but a user is meant to arrive at ${members[arrival.intended]?.key}`;
}

/** The structure held, with what the page's structure gave rise to added to it. */
function withStructure(held: RepresentationInput["structure"], movements: readonly ExpectedMovement[], arrivals: readonly ArrivalMembers[]): NonNullable<RepresentationInput["structure"]> {
  const moves = added(held?.movements, movements), arrives = added(held?.arrivals, arrivals);
  return { ...held, ...(moves.length ? { movements: moves } : {}), ...(arrives.length ? { arrivals: arrives } : {}) };
}

/** The recognitions held, with `found` among them. A collection recognized before is never recognized differently. */
function withRecognition(gap: Gap, held: readonly RecognizedCollection[] = [], found: RecognizedCollection): readonly RecognizedCollection[] {
  const before = held.find((item) => item.collection === found.collection && sameScope(item.scope, found.scope));
  if (!before) return [...held, found];
  if (canonicalJson(before) !== canonicalJson(found)) unsupported(`${describeFrontier(gap)} was recognized before, and is not the same now`);
  return held;
}

/**
 * The one entry that `value` selects: the one among those the selector may select whose EntryBinding it is. The binding
 * decides what a value means and nothing is inferred from its syntax, so a value that none declares selects no entry, and
 * one that several declare selects none of them.
 */
function entryBoundTo(model: UjgModel, { source, selector }: Selection, value: string): Id {
  const bound = selectableEntries(model.graph, source, selector).filter((entry) => entryBindingsOf(model.entryBinding, entry).some((binding) => binding.value === value));
  if (bound.length === 1) return bound[0]!;
  return unsupported(bound.length
    ? `${value} is the EntryBinding of several entries that ${selector} may select (${bound.join(", ")}), so it selects none of them`
    : `${value} is the EntryBinding of no entry that ${selector} may select at ${source.vertex}, and a value that no EntryBinding declares selects no entry`);
}

/** The entry that a selection frontier needs, as it was selected before the movement that takes it, from what the page declares for it. */
function integrateSelection(model: UjgModel, frontier: Selection, recognized: RecognizedMembers | RecognizedSelection, previous: RepresentationInput): Integrated {
  if (!("value" in recognized)) return unsupported(`${describeFrontier(frontier)} needs the value that an object declares for the entry it selects, and members were recognized`);
  const { source, selector } = frontier;
  const selected = { source, selector, entries: [entryBoundTo(model, frontier, recognized.value)] };
  const representation: RepresentationInput = { ...previous, structure: { ...previous.structure, selections: added(previous.structure?.selections, [selected]) } };
  const [disagreement] = representationInformation(model, representation).disagreements;
  if (disagreement) unsupported(`What was recognized at ${describeFrontier(frontier)} disagrees with what was expected: ${disagreement}`);
  return { representation };
}

/** `previous` with what was recognized at `frontier`. */
export function integrate(model: UjgModel, frontier: ConcreteFrontier, recognized: RecognizedMembers | RecognizedSelection, previous: RepresentationInput = {}, readingOrder: ReadingOrder = []): Integrated {
  requireReadingOrder(model, readingOrder);
  if (frontier.kind === "selection") return integrateSelection(model, frontier, recognized, previous);
  if (!("members" in recognized)) return unsupported(`${describeFrontier(frontier)} needs the members of a collection, and the value of a selection was recognized`);
  const { collection, scope } = frontier;
  requireMembers(frontier, recognized);
  const members = keyed(frontier, recognized);
  const addresses = members.map(({ key }) => ({ collection, scope, key }));
  const gives = structureFor(frontier, addresses, recognized.arrival);
  const representation: RepresentationInput = {
    structure: withStructure(previous.structure, [...gives.movements ?? [], ...adjacency(model, frontier, recognized.complete, addresses, readingOrder)], gives.arrivals ?? []),
    recognition: withRecognition(frontier, previous.recognition, { collection, scope, complete: recognized.complete, members })
  };
  const [disagreement] = representationInformation(model, representation).disagreements;
  if (disagreement) unsupported(`What was recognized at ${describeFrontier(frontier)} disagrees with what was expected: ${disagreement}`);
  const mismatch = frontier.kind === "arrival" ? mismatchOf(members, recognized.arrival) : undefined;
  return { representation, ...(mismatch ? { mismatch } : {}) };
}
