// Entry choices refine the stays allocated by one lifecycle. Parents are allocated before their children, so
// each child's address includes the actual member chosen for its parent on that branch.
import { unsupported } from "../errors.js";
import { arrivalMembers, type ConcreteStructure } from "./concrete.js";
import { sealed, withJourney, type Configuration, type JourneyOccurrence, type OccurrenceId } from "./configuration.js";
import { collectionOf, type GraphModel } from "./model.js";
import { keyOf, memberAt, sameMember, sameScope, scopeOf, type ConcreteMember, type ConcreteScope } from "./position.js";

/** One outcome of the entered stays: `arrivals` are the members chosen where several were supplied. */
type Arrival = Readonly<{ after: Configuration; arrivals: readonly ConcreteMember[]; limit?: string }>;

/** The stays entered at a StateCollection: those of new Journeys, and that of a sibling replaced through an entry. */
const entrySites = (model: GraphModel, before: Configuration, after: Configuration, selected?: OccurrenceId) => [...after.journeys.values()].filter((stay) => {
  const previous = before.journeys.get(stay.id);
  return (!previous || (stay.id === selected && previous.vertexOccurrence !== stay.vertexOccurrence)) && collectionOf(model, stay.vertex);
});

const noMember = ({ entry }: JourneyOccurrence) => `Collection arrival at ${entry} has no member`;

/**
 * What one entered stay makes of an outcome, in the scope its parent already has there. Nothing supplied leaves the stay
 * unidentified, no member is a limit, one identifies it, and several branch unless `chosen` selects among them.
 */
function arriveAt(structure: ConcreteStructure | undefined, stay: JourneyOccurrence, outcome: Arrival, chosen: readonly ConcreteMember[]): readonly Arrival[] {
  const { after, arrivals, limit } = outcome;
  const supplied = limit === undefined ? arrivalMembers(structure, stay.entry, scopeOf(after, stay)) : undefined;
  if (!supplied) return [outcome];
  if (!supplied.length) return [{ ...outcome, limit: noMember(stay) }];
  const selected = supplied.filter((member) => chosen.some((item) => sameMember(item, member)));
  return (selected.length ? selected : supplied).map((member) => ({
    after: withJourney(after, { ...stay, member: keyOf(member) }), arrivals: supplied.length > 1 ? Object.freeze([...arrivals, member]) : arrivals
  }));
}

/** Every outcome of entering `sites`, parents first. Where the last open one ends at a limit there is nothing to choose. */
function resolveArrivals(structure: ConcreteStructure | undefined, opened: Configuration, sites: readonly JourneyOccurrence[], chosen: readonly ConcreteMember[] = []): readonly Arrival[] {
  let outcomes: readonly Arrival[] = [{ after: opened, arrivals: [] }];
  for (const stay of sites) {
    outcomes = outcomes.flatMap((outcome) => arriveAt(structure, stay, outcome, chosen));
    if (outcomes.every(({ limit }) => limit !== undefined)) return [{ after: opened, arrivals: [], limit: noMember(stay) }];
  }
  return outcomes;
}

export const movementArrivals = (model: GraphModel, structure: ConcreteStructure | undefined, before: Configuration, opened: Configuration, selected?: OccurrenceId): readonly Arrival[] =>
  resolveArrivals(structure, opened, entrySites(model, before, opened, selected));

/** An opening has no candidates to choose among: it arrives in exactly one way, or not at all. */
export function openingArrivals(model: GraphModel, structure: ConcreteStructure | undefined, before: Configuration, opened: Configuration, members: readonly ConcreteMember[]): Configuration {
  const outcomes = resolveArrivals(structure, opened, entrySites(model, before, opened), members);
  const { after, limit } = outcomes[0]!;
  if (outcomes.length > 1) unsupported(`Ambiguous arrival: the opening must select one of ${outcomes.map(({ arrivals }) => arrivals.map(({ collection, key }) => `${key} of ${collection}`).join(" with ")).join(", ")}`);
  if (limit !== undefined) unsupported(limit);
  assertArrivals(before, after, members);
  return after;
}

/** A proposal cannot attach selections to retained stays, unrelated scopes or unused collection arrivals. */
export function assertArrivals(before: Configuration, after: Configuration, members: readonly ConcreteMember[]): void {
  for (const member of members) {
    const entered = [...after.journeys.values()].some((item) => before.journeys.get(item.id)?.vertexOccurrence !== item.vertexOccurrence && sameMember(memberAt(after, item), member));
    if (!entered) unsupported(`Unauthorized arrival member ${member.key} of ${member.collection}`);
  }
}

/** The one stay at `vertex` that arrived through `entry` in `scope` and was not identified when it arrived, as `member`. */
export function establishArrival(configuration: Configuration, { entry, vertex, scope }: Readonly<{ entry: string; vertex: string; scope: ConcreteScope }>, member: ConcreteMember): Configuration {
  const stays = [...configuration.journeys.values()].filter((stay) =>
    stay.status === "active" && stay.member === undefined && stay.entry === entry && stay.vertex === vertex && sameScope(scopeOf(configuration, stay), scope));
  if (stays.length !== 1) unsupported(`${member.key} of ${member.collection} is no member of exactly one arrival at ${entry}`);
  return sealed(withJourney(configuration, { ...stays[0]!, member: keyOf(member) }));
}
