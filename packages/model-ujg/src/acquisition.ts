// What a page showed, as the input of the relationship it was read for. Recognition is evidence of what is there, and is
// kept as it was found, with the structure it gives rise to. Nothing is added to what was read for another
// relationship, and nothing here reads or drives an application.
import { memberName, type RecognizedMembers, type RecognizedSelection } from "@journey-mesh/plugin";

import { unsupported } from "./errors.js";
import { selectableEntries, type ExpectedMovement } from "./graph/concrete.js";
import type { ConcreteMember } from "./graph/position.js";
import type { UjgModel } from "./model/model.js";
import type { Id } from "./modules/core.js";
import { entryBindingsOf } from "./modules/entry-binding.js";
import type { RecognizedCollection } from "./modules/observability.js";
import { describeFrontier } from "./planner/frontier.js";
import type { ConcreteFrontier } from "./planner/resolver.js";
import type { RepresentationInput } from "./representation.js";

type Gap = Exclude<ConcreteFrontier, { kind: "selection" }>;
type Selection = Extract<ConcreteFrontier, { kind: "selection" }>;

function keyed(gap: Gap, { members }: RecognizedMembers): RecognizedCollection["members"] {
  const found = members.map(({ locator, matches }) => ({ key: memberName(locator), matches, locator }));
  if (found.some(({ key }) => !key) || new Set(found.map(({ key }) => key)).size !== found.length) {
    unsupported(`The members of ${describeFrontier(gap)} cannot be told apart: each needs a locator the model declares or an accessible name, and no two may have the same`);
  }
  return found;
}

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
function selectionInput(model: UjgModel, frontier: Selection, recognized: RecognizedMembers | RecognizedSelection): RepresentationInput {
  if (!("value" in recognized)) return unsupported(`${describeFrontier(frontier)} needs the value that an object declares for the entry it selects, and members were recognized`);
  const { source, selector } = frontier;
  return { structure: { selections: [{ source, selector, entries: [entryBoundTo(model, frontier, recognized.value)] }] } };
}

/** What was recognized at `frontier`, as input. Whether it agrees with what was expected is for the resolution to say. */
export function acquiredInput(model: UjgModel, frontier: ConcreteFrontier, recognized: RecognizedMembers | RecognizedSelection, readingOrder: ReadingOrder = []): RepresentationInput {
  requireReadingOrder(model, readingOrder);
  if (frontier.kind === "selection") return selectionInput(model, frontier, recognized);
  if (!("members" in recognized)) return unsupported(`${describeFrontier(frontier)} needs the members of a collection, and the value of a selection was recognized`);
  const { collection, scope } = frontier;
  requireMembers(frontier, recognized);
  const members = keyed(frontier, recognized);
  const addresses = members.map(({ key }) => ({ collection, scope, key }));
  const gives = structureFor(frontier, addresses, recognized.arrival);
  const movements = [...gives.movements ?? [], ...adjacency(model, frontier, recognized.complete, addresses, readingOrder)];
  return {
    structure: { ...gives, ...(movements.length ? { movements } : {}) },
    recognition: [{ collection, scope, complete: recognized.complete, members }]
  };
}
