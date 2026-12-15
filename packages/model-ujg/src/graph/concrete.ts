// Concrete structure supplied by a caller, independently of recognition. Addresses use containing Graph paths and
// ancestor members; stays remain occurrence identities allocated by the ordinary Graph lifecycle.
import { snapshot, unsupported } from "../errors.js";
import type { Id } from "../modules/core.js";
import { containersOf, crossingsFrom, entryTransitionsFrom, type Direction } from "./edges.js";
import { collectionOf, holdersOf, permitsEntry, permittedEntries, type GraphModel, type ModelEntryTransition } from "./model.js";
import {
  memberScope, memberKey, positionKey, sameScope, scopeKey, type ConcreteMember, type ConcretePosition, type ConcreteScope, type ScopePart
} from "./position.js";

export type ExpectedMovement = Readonly<{ source: ConcretePosition; transition: Id; direction?: Direction; destinations: readonly ConcreteMember[] }>;
export type ArrivalMembers = Readonly<{ entry: Id; scope: ConcreteScope; members: readonly ConcreteMember[] }>;
export type SelectedEntries = Readonly<{ source: ConcretePosition; selector: Id; entries: readonly Id[] }>;
export type ConcreteStructure = Readonly<{
  members?: readonly ConcreteMember[];
  movements?: readonly ExpectedMovement[];
  arrivals?: readonly ArrivalMembers[];
  selections?: readonly SelectedEntries[];
}>;

const movementKey = (source: ConcretePosition, transition: Id, direction?: Direction) => JSON.stringify([positionKey(source), transition, direction]);
const arrivalKey = (entry: Id, scope: ConcreteScope) => JSON.stringify([entry, scopeKey(scope)]);
const selectionKey = (source: ConcretePosition, selector: Id) => JSON.stringify([positionKey(source), selector]);

function relationships({ movements = [], arrivals = [], selections = [] }: ConcreteStructure) {
  return {
    movements: indexBy(movements, (item) => movementKey(item.source, item.transition, item.direction), "expected movement"),
    arrivals: indexBy(arrivals, (item) => arrivalKey(item.entry, item.scope), "arrival"),
    selections: indexBy(selections, (item) => selectionKey(item.source, item.selector), "entry selection")
  };
}
const indexed = new WeakMap<ConcreteStructure, { model: GraphModel; index: ReturnType<typeof relationships> }>();
const indexOf = (structure?: ConcreteStructure) => structure && (indexed.get(structure)?.index ?? relationships(structure));

export function validateScope(model: GraphModel, scope: ConcreteScope): void {
  if (!scope.length) unsupported("Concrete scope must identify a Journey");
  for (const [index, part] of scope.entries()) {
    if (!model.journeys.has(part.journey)) unsupported(`Concrete scope names unknown Journey ${part.journey}`);
    const previous = scope[index - 1];
    if (previous?.member && (typeof previous.member.key !== "string" || !previous.member.key)) unsupported("Concrete scope member key must be nonempty");
    if ((previous || part.via !== undefined) && !liesIn(model, part, previous)) unsupported(previous
      ? `Concrete scope ${part.journey} is not contained through ${part.via} in ${placeOf(previous)}` : `Invalid root scope ${part.via}`);
  }
  if (scope.at(-1)!.member) unsupported("A concrete scope member must contain another Journey");
}

const placeOf = ({ journey, member }: ScopePart) => `${journey}, ${member ? `at a member of ${member.collection}` : "which names no member"}`;

/** Whether a part lies where it says: inside the part before it, at that part's member exactly when it lies in one, or in a vertex no Journey owns. */
const liesIn = (model: GraphModel, part: ScopePart, outer?: ScopePart): boolean => containersOf(model, part.journey).some(({ via, vertex }) =>
  via === part.via && model.vertices.get(vertex)!.journey === outer?.journey && collectionOf(model, vertex)?.id === outer?.member?.collection);

export function validateMember(model: GraphModel, member: ConcreteMember): void {
  validateCollectionScope(model, member.collection, member.scope);
  if (typeof member.key !== "string" || !member.key.length) unsupported("Concrete member key must be nonempty");
}

export function validateCollectionScope(model: GraphModel, collectionId: Id, scope: ConcreteScope): void {
  validateScope(model, scope);
  const collection = model.stateCollections.get(collectionId);
  if (!collection || model.vertices.get(collection.member)?.journey !== scope.at(-1)!.journey) unsupported(`Invalid collection or scope ${collectionId}`);
}

function validatePosition(model: GraphModel, source: ConcretePosition): void {
  validateScope(model, source.scope);
  if (model.vertices.get(source.vertex)?.journey !== source.scope.at(-1)!.journey) unsupported(`Concrete source ${source.vertex} belongs to another scope`);
  if (source.member !== undefined) validateMember(model, { collection: collectionOf(model, source.vertex)?.id ?? "", scope: source.scope, key: source.member });
}

/** Items by their identity, each of which is stated once. */
export function indexBy<T>(items: readonly T[], key: (item: T) => string, label: string): Map<string, T> {
  const seen = new Map<string, T>();
  for (const item of items) {
    const identity = key(item);
    if (seen.has(identity)) unsupported(`Duplicate or contradictory ${label}: ${identity}`);
    seen.set(identity, item);
  }
  return seen;
}

function validateMovement(model: GraphModel, movement: ExpectedMovement): void {
  const { source, transition, direction, destinations } = movement;
  validatePosition(model, source);
  const crossing = crossingsFrom(model, source.scope.at(-1)!.journey, source.vertex).find((item) => item.edge.id === transition && item.direction === direction);
  if (!crossing) unsupported(`Expected movement ${transition} is not offered at ${source.vertex} in that direction`);
  if (crossing.collection && source.member === undefined) unsupported(`Expected member movement ${transition} must identify its source member`);
  validateMembersAt(model, crossing.to, source.scope, destinations, `Expected movement ${transition}`);
  if (crossing.collection && destinations.some((member) => member.key === source.member)) unsupported(`Member transition ${transition} must enter another member`);
}

/** What leads to `vertex` in `scope` names distinct members of the StateCollection there, in that scope. */
function validateMembersAt(model: GraphModel, vertex: Id, scope: ConcreteScope, members: readonly ConcreteMember[], leading: string): void {
  const collection = collectionOf(model, vertex);
  if (!collection) unsupported(`${leading} does not target a StateCollection`);
  for (const member of members) {
    validateMember(model, member);
    if (member.collection !== collection.id || !sameScope(member.scope, scope)) unsupported(`${leading} has a wrongly scoped member`);
  }
  indexBy(members, memberKey, `member: ${leading}`);
}

function validateArrival(model: GraphModel, arrival: ArrivalMembers): void {
  validateScope(model, arrival.scope);
  const entry = model.entries.get(arrival.entry);
  if (entry?.journey !== arrival.scope.at(-1)!.journey) unsupported(`Arrival ${arrival.entry} has the wrong scope`);
  validateMembersAt(model, entry.state, arrival.scope, arrival.members, `Arrival ${arrival.entry}`);
}

/** The entries that every entry transition offering `selector` at `source` permits: what it may select, never what it did. */
export function selectableEntries(model: GraphModel, { vertex }: ConcretePosition, selector: Id): readonly Id[] {
  const edges = entryTransitionsFrom(model, vertex).filter((edge) => edge.entrySelector === selector);
  if (!edges.length) unsupported(`EntrySelector ${selector} is not offered at ${vertex}`);
  return [...model.entries.keys()].filter((entry) => edges.every((edge) => permitsEntry(model, edge, entry)));
}

function validateEntrySelection(model: GraphModel, selection: SelectedEntries): void {
  validatePosition(model, selection.source);
  const selectable = selectableEntries(model, selection.source, selection.selector);
  for (const entry of selection.entries) if (!selectable.includes(entry)) unsupported(`EntrySelector ${selection.selector} cannot select ${entry}`);
  indexBy(selection.entries, (entry) => entry, "selected entry");
}

const memberPosition = (model: GraphModel, member: ConcreteMember): ConcretePosition =>
  ({ scope: member.scope, vertex: model.stateCollections.get(member.collection)!.member, member: member.key });

function validateBorders(model: GraphModel, movements: ReadonlyMap<string, ExpectedMovement>): void {
  for (const movement of movements.values()) {
    if (model.transitions.get(movement.transition)?.kind !== "adjacent" || movement.source.member === undefined) continue;
    for (const destination of movement.destinations) {
      const source = memberPosition(model, destination);
      const inverse = movements.get(movementKey(source, movement.transition, movement.direction === "forward" ? "backward" : "forward"))?.destinations;
      if (inverse && !inverse.some((member) => member.key === movement.source.member && sameScope(member.scope, movement.source.scope))) unsupported(`Contradictory expected border ${movement.transition} at ${movement.source.member}`);
    }
  }
}

/** Validate once at the library boundary, detach, and freeze recursively. Empty lists mean known absence. */
export function concreteStructure(model: GraphModel, input: ConcreteStructure = {}): ConcreteStructure {
  if (indexed.get(input)?.model === model) return input;
  const frozen = snapshot(input);
  const { members = [], movements = [], arrivals = [], selections = [] } = frozen;
  for (const member of members) validateMember(model, member);
  indexBy(members, memberKey, "concrete member");
  for (const movement of movements) validateMovement(model, movement);
  for (const arrival of arrivals) validateArrival(model, arrival);
  for (const selection of selections) validateEntrySelection(model, selection);
  const index = relationships(frozen);
  validateBorders(model, index.movements);
  indexed.set(frozen, { model, index });
  return frozen;
}

export const expectedDestinations = (structure: ConcreteStructure | undefined, source: ConcretePosition, transition: Id, direction?: Direction) =>
  indexOf(structure)?.movements.get(movementKey(source, transition, direction))?.destinations;

export const arrivalMembers = (structure: ConcreteStructure | undefined, entry: Id, scope: ConcreteScope) =>
  indexOf(structure)?.arrivals.get(arrivalKey(entry, scope))?.members;

export const selectedEntries = (structure: ConcreteStructure | undefined, source: ConcretePosition, selector: Id) =>
  indexOf(structure)?.selections.get(selectionKey(source, selector))?.entries;

/** Candidate restrictions and supplied selections remain distinct for every consumer, including coverage resolvers. */
export function entryAlternatives(model: GraphModel, structure: ConcreteStructure | undefined, edge: ModelEntryTransition, source?: ConcretePosition): Readonly<{ entries: readonly Id[]; established: boolean; known: boolean }> {
  if (edge.toEntry !== undefined) return { entries: [edge.toEntry], established: true, known: true };
  const supplied = source && selectedEntries(structure, source, edge.entrySelector!);
  return { entries: supplied ?? permittedEntries(model, edge), known: supplied !== undefined, established: supplied?.length === 1 };
}

/** Known concrete offering contexts; their membership supplies no selection or reachability evidence. */
export function entryPositions(model: GraphModel, structure: ConcreteStructure, edge: ModelEntryTransition): readonly (ConcretePosition | undefined)[] {
  const positions = [
    ...knownMembers(model, structure).flatMap((member) => edge.sources.flatMap((vertex) => positionsIn(model, member, vertex))),
    ...structure.selections?.filter((item) => item.selector === edge.entrySelector && edge.sources.includes(item.source.vertex)).map((item) => item.source) ?? []
  ];
  return positions.length ? [...new Map(positions.map((position) => [positionKey(position), position])).values()] : [undefined];
}

/** All supplied structural membership, including the endpoints of partial relationship information. */
export function knownMembers(model: GraphModel, structure: ConcreteStructure): readonly ConcreteMember[] {
  const sources = [...structure.movements?.map((item) => item.source) ?? [], ...structure.selections?.map((item) => item.source) ?? []];
  const members = [...structure.members ?? [], ...structure.arrivals?.flatMap((item) => item.members) ?? [], ...structure.movements?.flatMap((item) => item.destinations) ?? [],
    ...sources.flatMap((source) => source.member === undefined ? [] : [{ collection: collectionOf(model, source.vertex)!.id, scope: source.scope, key: source.member }])];
  return [...new Map(members.map((member) => [memberKey(member), member])).values()];
}

/** Where `vertex` lies inside `member`: at the member itself, or in the ordinary Journeys nested in it, never in an invoked one. */
function positionsIn(model: GraphModel, member: ConcreteMember, vertex: Id, below: readonly Id[] = []): readonly ConcretePosition[] {
  const collection = collectionOf(model, vertex);
  if (collection) return collection.id === member.collection ? [memberPosition(model, member)] : [];
  const { journey } = model.vertices.get(vertex)!;
  if (journey === undefined || below.includes(journey)) return [];
  return holdersOf(model, journey).flatMap((holder) => positionsIn(model, member, holder.id, [...below, journey])
    .filter(({ scope }) => !scope.some((part) => part.journey === journey))
    .map((outer) => ({ scope: [...(outer.member === undefined ? outer.scope : memberScope(member)), { journey, via: holder.id }], vertex })));
}
