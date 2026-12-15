// What a page showed, as the representation a resolution goes on with. Recognition is evidence of what is there, and is
// kept as it was found: the structure it gives rise to is added next to what was expected, never over it, and anything
// that disagrees is refused here, so that no movement depends on it. Nothing here reads or drives an application.
import { canonicalJson } from "@journey-mesh/core";
import type { DerivedLocator, Integrated, RecognizedMembers } from "@journey-mesh/plugin";

import { unsupported } from "./errors.js";
import type { ArrivalMembers, ExpectedMovement } from "./graph/concrete.js";
import type { ConcreteMember } from "./graph/position.js";
import { sameScope } from "./graph/position.js";
import type { UjgModel } from "./model/model.js";
import type { RecognizedCollection } from "./modules/observability.js";
import { describeFrontier } from "./planner/frontier.js";
import type { ConcreteFrontier } from "./planner/resolver.js";
import { representationInformation, type RepresentationInput } from "./representation.js";

type Gap = Exclude<ConcreteFrontier, { kind: "selection" }>;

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

/** The order of the members, where the collection declares exactly one AdjacentTransition, and the page showed every member of it. */
function adjacency(model: UjgModel, { collection, scope }: Gap, complete: boolean, members: readonly ConcreteMember[]): readonly ExpectedMovement[] {
  const { memberTransitions, member } = model.graph.stateCollections.get(collection)!;
  const [transition, ...others] = memberTransitions.filter((id) => model.graph.transitions.get(id)?.kind === "adjacent");
  if (!complete || transition === undefined || others.length) return [];
  return members.flatMap((at, index) => (["forward", "backward"] as const).map((direction) => {
    const next = members[index + (direction === "forward" ? 1 : -1)];
    return { source: { scope, vertex: member, member: at.key }, transition, direction, destinations: next ? [next] : [] };
  }));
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

/** `previous` with what was recognized at `frontier`. */
export function integrate(model: UjgModel, frontier: ConcreteFrontier, recognized: RecognizedMembers, previous: RepresentationInput = {}): Integrated {
  if (frontier.kind === "selection") return unsupported(`Nothing a page shows says which entry ${frontier.selector} selects at ${frontier.source.vertex}`);
  const { collection, scope } = frontier;
  const members = keyed(frontier, recognized);
  const addresses = members.map(({ key }) => ({ collection, scope, key }));
  const gives = structureFor(frontier, addresses, recognized.arrival);
  const representation: RepresentationInput = {
    structure: withStructure(previous.structure, [...gives.movements ?? [], ...adjacency(model, frontier, recognized.complete, addresses)], gives.arrivals ?? []),
    recognition: withRecognition(frontier, previous.recognition, { collection, scope, complete: recognized.complete, members })
  };
  const [disagreement] = representationInformation(model, representation).disagreements;
  if (disagreement) unsupported(`What was recognized at ${describeFrontier(frontier)} disagrees with what was expected: ${disagreement}`);
  const mismatch = frontier.kind === "arrival" ? mismatchOf(members, recognized.arrival) : undefined;
  return { representation, ...(mismatch ? { mismatch } : {}) };
}
