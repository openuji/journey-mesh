// Concrete structure supplied by a caller, independently of recognition. Addresses use containing Graph paths and
// ancestor members; stays remain occurrence identities allocated by the ordinary Graph lifecycle.
import { snapshot, unsupported } from "../errors.js";
import type { Id } from "../modules/core.js";
import { ancestry, type Configuration, type JourneyOccurrence } from "./configuration.js";
import { crossingsFrom, type Direction } from "./edges.js";
import { collectionOf, holdersOf, permitsEntry, permittedEntries, type GraphModel, type ModelEntryTransition } from "./model.js";

export type MemberKey = Readonly<{ collection: Id; key: string }>;
export type ScopePart = Readonly<{ journey: Id; via?: Id; member?: MemberKey }>;
export type ConcreteScope = readonly ScopePart[];
export type ConcreteMember = MemberKey & Readonly<{ scope: ConcreteScope }>;
export type ConcretePosition = Readonly<{ scope: ConcreteScope; vertex: Id; member?: string }>;
export type ExpectedMovement = Readonly<{ source: ConcretePosition; transition: Id; direction?: Direction; destinations: readonly ConcreteMember[] }>;
export type ArrivalMembers = Readonly<{ entry: Id; scope: ConcreteScope; members: readonly ConcreteMember[] }>;
export type SelectedEntries = Readonly<{ source: ConcretePosition; selector: Id; entries: readonly Id[] }>;
export type ConcreteStructure = Readonly<{
  members?: readonly ConcreteMember[];
  movements?: readonly ExpectedMovement[];
  arrivals?: readonly ArrivalMembers[];
  selections?: readonly SelectedEntries[];
}>;

type MovementIndex = ReadonlyMap<string, ReadonlyMap<Id, ReadonlyMap<Direction | undefined, readonly ConcreteMember[]>>>;
const indexed = new WeakMap<ConcreteStructure, Readonly<{ model: GraphModel; movements: MovementIndex }>>();

function indexMovements(movements: readonly ExpectedMovement[]): MovementIndex {
  const sources = new Map<string, Map<Id, Map<Direction | undefined, readonly ConcreteMember[]>>>();
  for (const movement of movements) {
    const source = positionKey(movement.source);
    const transitions = sources.get(source) ?? new Map();
    const directions = transitions.get(movement.transition) ?? new Map();
    directions.set(movement.direction, movement.destinations);
    transitions.set(movement.transition, directions);
    sources.set(source, transitions);
  }
  return sources;
}

export const scopeKey = (scope: ConcreteScope): string => JSON.stringify(scope.map(({ journey, via, member }) => [journey, via ?? null, member?.collection ?? null, member?.key ?? null]));
export const memberKey = (member: ConcreteMember | undefined): string => member === undefined ? "" : JSON.stringify([member.collection, scopeKey(member.scope), member.key]);
export const sameMember = (left: ConcreteMember | undefined, right: ConcreteMember | undefined): boolean => left === right || memberKey(left) === memberKey(right);
export const sameScope = (left: ConcreteScope, right: ConcreteScope): boolean => scopeKey(left) === scopeKey(right);
export const positionKey = (position: ConcretePosition): string => JSON.stringify([scopeKey(position.scope), position.vertex, position.member ?? null]);

export function scopeOf(configuration: Configuration, occurrence: JourneyOccurrence): ConcreteScope {
  return [...ancestry(configuration, occurrence.id)].reverse().map((item, index, path) => {
    const via = item.invokedFrom?.edge ?? configuration.composites.get(item.parentScope ?? "")?.composite;
    const member = index < path.length - 1 && item.member ? { collection: item.member.collection, key: item.member.key } : undefined;
    return { journey: item.journey, ...(via === undefined ? {} : { via }), ...(member === undefined ? {} : { member }) };
  });
}

export const positionOf = (configuration: Configuration, source: JourneyOccurrence): ConcretePosition => ({
  scope: scopeOf(configuration, source), vertex: source.vertex, ...(source.member ? { member: source.member.key } : {})
});

export function validateScope(model: GraphModel, scope: ConcreteScope): void {
  if (!scope.length) unsupported("Concrete scope must identify a Journey");
  for (const [index, part] of scope.entries()) {
    if (!model.journeys.has(part.journey)) unsupported(`Concrete scope names unknown Journey ${part.journey}`);
    const previous = scope[index - 1];
    if (previous === undefined) {
      if (part.via !== undefined && !holdersOf(model, part.journey).some((holder) => holder.id === part.via && holder.journey === undefined)) unsupported(`Invalid root scope ${part.via}`);
    } else validateContainment(model, previous, part);
    if (part.member !== undefined && (index === scope.length - 1 || !scopeCollection(model, scope[index + 1]!.via, part.member))) unsupported(`Concrete scope member ${part.member.key} has no containing collection`);
  }
}

function scopeCollection(model: GraphModel, via: Id | undefined, member: MemberKey): boolean {
  if (!member.key || typeof member.key !== "string") return false;
  if (collectionOf(model, via ?? "")?.id === member.collection) return true;
  return model.entryTransitions.get(via ?? "")?.sources.some((source) => collectionOf(model, source)?.id === member.collection) ?? false;
}

function validateContainment(model: GraphModel, previous: ScopePart, part: ScopePart): void {
  const holder = holdersOf(model, part.journey).find((vertex) => vertex.id === part.via && vertex.journey === previous.journey);
  const invoking = model.entryTransitions.get(part.via ?? "");
  const invocation = invoking?.kind === "invoking" && invoking.sources.some((id) => model.vertices.get(id)?.journey === previous.journey)
    && model.journeys.get(part.journey)!.entries.some((entry) => permitsEntry(model, invoking, entry));
  if (!holder && !invocation) unsupported(`Concrete scope ${part.journey} is not contained through ${part.via} in ${previous.journey}`);
}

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

function unique<T>(items: readonly T[], key: (item: T) => string, label: string): void {
  const seen = new Set<string>();
  for (const item of items) {
    const identity = key(item);
    if (seen.has(identity)) unsupported(`Duplicate or contradictory ${label}: ${identity}`);
    seen.add(identity);
  }
}

function validateMovement(model: GraphModel, movement: ExpectedMovement): void {
  const { source, transition, direction, destinations } = movement;
  validatePosition(model, source);
  const crossing = crossingsFrom(model, source.scope.at(-1)!.journey, source.vertex).find((item) => item.edge.id === transition && item.direction === direction);
  if (!crossing) unsupported(`Expected movement ${transition} is not offered at ${source.vertex} in that direction`);
  if (crossing.collection && source.member === undefined) unsupported(`Expected member movement ${transition} must identify its source member`);
  const collection = collectionOf(model, crossing.to);
  if (!collection) unsupported(`Expected member movement ${transition} does not target a StateCollection`);
  for (const member of destinations) {
    validateMember(model, member);
    if (member.collection !== collection?.id || !sameScope(member.scope, source.scope)) unsupported(`Expected movement ${transition} has a wrongly scoped destination`);
    if (crossing.collection && source.member === member.key) unsupported(`Member transition ${transition} must enter another member`);
  }
  unique(destinations, memberKey, "movement destination");
}

function validateArrival(model: GraphModel, arrival: ArrivalMembers): void {
  validateScope(model, arrival.scope);
  const entry = model.entries.get(arrival.entry);
  if (entry?.journey !== arrival.scope.at(-1)!.journey) unsupported(`Arrival ${arrival.entry} has the wrong scope`);
  if (!collectionOf(model, entry.state)) unsupported(`Arrival ${arrival.entry} does not target a StateCollection`);
  for (const member of arrival.members) {
    validateMember(model, member);
    if (member.collection !== collectionOf(model, entry.state)?.id || !sameScope(member.scope, arrival.scope)) unsupported(`Arrival ${arrival.entry} has a wrongly scoped member`);
  }
  unique(arrival.members, memberKey, "arrival member");
}

function validateEntrySelection(model: GraphModel, selection: SelectedEntries): void {
  validatePosition(model, selection.source);
  const edges = [...model.entryTransitions.values()].filter((edge) => edge.entrySelector === selection.selector && edge.sources.includes(selection.source.vertex));
  if (!edges.length) unsupported(`EntrySelector ${selection.selector} is not offered at ${selection.source.vertex}`);
  for (const entry of selection.entries) if (!edges.every((edge) => permitsEntry(model, edge, entry))) unsupported(`EntrySelector ${selection.selector} cannot select ${entry}`);
  unique(selection.entries, (entry) => entry, "selected entry");
}

function validateBorders(model: GraphModel, movements: readonly ExpectedMovement[]): void {
  const index = indexMovements(movements);
  for (const movement of movements) {
    if (model.transitions.get(movement.transition)?.kind !== "adjacent" || movement.source.member === undefined) continue;
    for (const destination of movement.destinations) {
      const source = { scope: destination.scope, vertex: model.stateCollections.get(destination.collection)!.member, member: destination.key };
      const inverse = index.get(positionKey(source))?.get(movement.transition)?.get(movement.direction === "forward" ? "backward" : "forward");
      if (inverse && !inverse.some((member) => member.key === movement.source.member && sameScope(member.scope, movement.source.scope))) unsupported(`Contradictory expected border ${movement.transition} at ${movement.source.member}`);
    }
  }
}

/** Validate once at the library boundary, detach, and freeze recursively. Empty lists mean known absence. */
export function concreteStructure(model: GraphModel, input: ConcreteStructure = {}): ConcreteStructure {
  if (indexed.get(input)?.model === model) return input;
  const { members = [], movements = [], arrivals = [], selections = [] } = input;
  for (const member of members) validateMember(model, member);
  unique(members, memberKey, "concrete member");
  for (const movement of movements) validateMovement(model, movement);
  unique(movements, (item) => JSON.stringify([positionKey(item.source), item.transition, item.direction]), "expected movement");
  validateBorders(model, movements);
  for (const arrival of arrivals) validateArrival(model, arrival);
  unique(arrivals, (item) => JSON.stringify([item.entry, scopeKey(item.scope)]), "arrival");
  for (const selection of selections) validateEntrySelection(model, selection);
  unique(selections, (item) => JSON.stringify([positionKey(item.source), item.selector]), "entry selection");
  const frozen = snapshot(input);
  indexed.set(frozen, { model, movements: indexMovements(frozen.movements ?? []) });
  return frozen;
}

export function expectedDestinations(configuration: Configuration, source: JourneyOccurrence, transition: Id, direction?: Direction): readonly ConcreteMember[] | undefined {
  const position = positionKey(positionOf(configuration, source));
  const index = configuration.structure && indexed.get(configuration.structure);
  if (index) return index.movements.get(position)?.get(transition)?.get(direction);
  return configuration.structure?.movements?.find((item) => positionKey(item.source) === position && item.transition === transition && item.direction === direction)?.destinations;
}

export const arrivalMembers = (structure: ConcreteStructure | undefined, entry: Id, scope: ConcreteScope): readonly ConcreteMember[] | undefined =>
  structure?.arrivals?.find((item) => item.entry === entry && sameScope(item.scope, scope))?.members;

export const selectedEntries = (configuration: Configuration, source: JourneyOccurrence, selector: Id) =>
  configuration.structure?.selections?.find((item) => item.selector === selector && positionKey(item.source) === positionKey(positionOf(configuration, source)))?.entries;

/** Candidate restrictions and supplied selections remain distinct for every consumer, including coverage resolvers. */
export function entryAlternatives(model: GraphModel, structure: ConcreteStructure | undefined, edge: ModelEntryTransition, source?: ConcretePosition): Readonly<{ entries: readonly Id[]; established: boolean; known: boolean }> {
  if (edge.toEntry !== undefined) return { entries: [edge.toEntry], established: true, known: true };
  const supplied = source && structure?.selections?.find((item) => item.selector === edge.entrySelector && positionKey(item.source) === positionKey(source));
  return { entries: supplied ? supplied.entries : permittedEntries(model, edge), known: supplied !== undefined, established: supplied !== undefined && supplied.entries.length === 1 };
}

/** Known concrete offering contexts; their membership supplies no selection or reachability evidence. */
export function entryPositions(model: GraphModel, structure: ConcreteStructure, edge: ModelEntryTransition): readonly (ConcretePosition | undefined)[] {
  const positions = [
    ...knownMembers(model, structure).flatMap((member) => {
      const state = model.stateCollections.get(member.collection)!.member;
      const direct = edge.sources.includes(state) ? [{ scope: member.scope, vertex: state, member: member.key }] : [];
      return [...direct, ...nestedPositions(model, member, edge.sources)];
    }),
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

function nestedPositions(model: GraphModel, member: ConcreteMember, sources: readonly Id[]): readonly ConcretePosition[] {
  const vertex = model.vertices.get(model.stateCollections.get(member.collection)!.member)!;
  const scopes: ConcreteScope[] = [];
  const enqueue = (composite: Id, scope: ConcreteScope) => {
    const vertex = model.vertices.get(composite)!;
    if (vertex.kind === "composite") for (const journey of vertex.subjourneys) {
      if (!scope.some((part) => part.journey === journey)) scopes.push([...scope, { journey, via: composite }]);
    }
  };
  enqueue(vertex.id, [...member.scope.slice(0, -1), { ...member.scope.at(-1)!, member: { collection: member.collection, key: member.key } }]);
  const positions: ConcretePosition[] = [];
  for (const scope of scopes) {
    const journey = scope.at(-1)!.journey;
    for (const source of sources) if (model.vertices.get(source)?.journey === journey && !collectionOf(model, source)) positions.push({ scope, vertex: source });
    for (const state of model.journeys.get(journey)!.states) if (!collectionOf(model, state)) enqueue(state, scope);
  }
  return positions;
}
