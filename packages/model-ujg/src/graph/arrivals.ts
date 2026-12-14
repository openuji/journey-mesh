// Entry choices refine the stays allocated by one lifecycle. Parents are allocated before their children, so
// each child's address includes the actual member chosen for its parent on that branch.
import { unsupported } from "../errors.js";
import { arrivalMembers } from "./concrete.js";
import { withJourney, type Configuration, type JourneyOccurrence, type OccurrenceId } from "./configuration.js";
import { collectionOf, type GraphModel } from "./model.js";
import { keyOf, memberAt, sameMember, sameScope, scopeOf, type ConcreteMember } from "./position.js";

type Arrival = Readonly<{ after: Configuration; arrivals?: readonly ConcreteMember[]; limit?: string }>;

/** Newly activated Journeys and a sibling whose stay was replaced through an entry. */
function* entrySites(model: GraphModel, before: Configuration, after: Configuration, selected?: OccurrenceId) {
  for (const occurrence of after.journeys.values()) {
    const previous = before.journeys.get(occurrence.id);
    if (previous && (previous.id !== selected || previous.vertexOccurrence === occurrence.vertexOccurrence)) continue;
    const collection = collectionOf(model, occurrence.vertex);
    if (collection) yield { occurrence, collection: collection.id };
  }
}

type EntrySite = Readonly<{ occurrence: JourneyOccurrence; collection: string }>;

/** Resolve supplied and unambiguous entries in activation order. Unresolved choices never stand for arrivals. */
function settle(opened: Configuration, sites: readonly EntrySite[], choices: readonly ConcreteMember[], start = 0) {
  let after = opened;
  let choice: { after: Configuration; occurrence: JourneyOccurrence; members: readonly ConcreteMember[]; next: number } | undefined;
  let limit: string | undefined;
  for (let index = start; index < sites.length; index++) {
    const { occurrence, collection } = sites[index]!;
    const scope = scopeOf(after, occurrence);
    const expected = arrivalMembers(after.structure, occurrence.entry, scope);
    const selected = choices.filter((member) => member.collection === collection && sameScope(member.scope, scope));
    if (selected.length > 1) unsupported(`Ambiguous arrival members for ${collection}`);
    const member = selected[0] ?? (expected?.length === 1 ? expected[0] : undefined);
    if (member) {
      if (!expected?.some((item) => sameMember(item, member))) unsupported(`Unauthorized arrival member ${member.key} of ${collection}`);
      after = withJourney(after, { ...occurrence, member: keyOf(member) });
    } else if (expected?.length === 0) limit ??= `Collection arrival at ${occurrence.entry} has no member`;
    else if (expected) choice ??= { after, occurrence, members: expected, next: index + 1 };
  }
  return { after, choice, limit };
}

export function movementArrivals(model: GraphModel, before: Configuration, opened: Configuration, selected?: OccurrenceId): readonly Arrival[] {
  const sites = [...entrySites(model, before, opened, selected)];
  function resolve(current: Configuration, start: number, choices: readonly ConcreteMember[]): Arrival[] {
    const { after, choice, limit } = settle(current, sites, choices, start);
    if (limit || !choice) return [{ after, ...(limit && { limit }), ...(choices.length ? { arrivals: choices } : {}) }];
    return choice.members.flatMap((member) => resolve(withJourney(choice.after, { ...choice.occurrence, member: keyOf(member) }), choice.next, [...choices, member]));
  }
  return resolve(opened, 0, []);
}

export function openingArrivals(model: GraphModel, before: Configuration, opened: Configuration, members: readonly ConcreteMember[]): Configuration {
  const { after } = settle(opened, [...entrySites(model, before, opened)], members);
  assertArrivals(before, after, members);
  return after;
}

/** A proposal cannot attach selections to retained stays, unrelated scopes or unused collection arrivals. */
export function assertArrivals(before: Configuration, after: Configuration, members: readonly ConcreteMember[]): void {
  for (const member of members) {
    const entered = [...after.journeys.values()].some((item) => before.journeys.get(item.id)?.vertexOccurrence !== item.vertexOccurrence && sameMember(memberAt(after, item), member));
    if (!entered) unsupported(`Unused or stale arrival member ${member.key} of ${member.collection}`);
  }
}
