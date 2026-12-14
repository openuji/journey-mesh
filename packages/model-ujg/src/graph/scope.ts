// Scope lifecycle primitives shared by every movement and arrival: activating a Journey with all children of a current
// CompositeState, replacing or keeping a vertex, a child reaching an exit, and removing a whole subtree.
import { unsupported } from "../errors.js";
import type { Id } from "../modules/core.js";
import {
  allocate, containment, emptyConfiguration, journeyOccurrence, nestedIn, withComposite, withJourney,
  type Configuration, type InvocationOrigin, type JourneyOccurrence, type OccurrenceId
} from "./configuration.js";
import type { GraphModel } from "./model.js";
import { collectionOf } from "./model.js";
import { arrivalMembers, concreteStructure, sameMember, sameScope, scopeOf, type ConcreteMember, type ConcreteStructure } from "./concrete.js";

/** Explicitly selected child entries, by child Journey: a parent `toEntry` selects only its owning child. */
export type EntrySelection = ReadonlyMap<Id, Id>;
const none: EntrySelection = new Map();

/** Recursive activation deeper than this is treated as unbounded, not as completion. */
export const maxDepth = 32;

type Activation = Readonly<{ configuration: Configuration; occurrence: OccurrenceId }>;

/**
 * The entry a child Journey starts at: the selected one, else its `defaultEntry`, else its only entry. This last
 * choice is a binding policy, not a Graph default; with several entries and no selection the child is unsupported.
 */
export function childEntry(model: GraphModel, journeyId: Id, selection: EntrySelection = none): Id {
  const journey = model.journeys.get(journeyId);
  if (!journey) throw new Error(`No Journey ${journeyId}`);
  const selected = selection.get(journeyId);
  if (selected !== undefined) {
    if (!journey.entries.includes(selected)) throw new Error(`${selected} is not an entry of ${journeyId}`);
    return selected;
  }
  if (journey.defaultEntry !== undefined) return journey.defaultEntry;
  if (journey.entries.length === 1) return journey.entries[0];
  unsupported(`${journeyId}: no entry is selected, and it has no defaultEntry and more than one entry`);
}

/**
 * A root Journey occurrence at an entry, with every scope its entry State opens. `arrival` selects child entries on
 * the way to an independently entered Step subject, at any depth.
 */
export function activateRoot(model: GraphModel, configuration: Configuration, entry: Id, arrival: EntrySelection = none, members: readonly ConcreteMember[] = [], invokedFrom?: InvocationOrigin): Activation {
  const journey = model.entries.get(entry)?.journey;
  if (journey === undefined) throw new Error(`No JourneyEntry ${entry}`);
  return activateJourney(model, configuration, { journey, entry, path: [], arrival, members, invokedFrom });
}

/** A CompositeState that no Journey owns, activated as a root scope with all its children. */
export function activateComposite(model: GraphModel, configuration: Configuration, composite: Id, arrival: EntrySelection = none, members: readonly ConcreteMember[] = []): Activation {
  const vertex = model.vertices.get(composite);
  if (vertex?.kind !== "composite" || vertex.journey !== undefined) throw new Error(`${composite} is not a CompositeState outside every Journey`);
  const [id, allocated] = allocate(configuration);
  return { configuration: openComposite(model, allocated, { composite, id, path: [], selection: none, arrival, members }), occurrence: id };
}

/** What an independent arrival activates: a JourneyEntry, or a CompositeState no Journey owns, with child entries. */
export type OpenRef = Readonly<{ entry: Id; select?: Readonly<Record<Id, Id>>; members?: readonly ConcreteMember[] }>;

/** The configuration an independent arrival starts with. */
export function openConfiguration(model: GraphModel, { entry, select = {}, members = [] }: OpenRef, structure?: ConcreteStructure): Configuration {
  const arrival = new Map(Object.entries(select));
  const start = structure === undefined ? emptyConfiguration : { ...emptyConfiguration, structure: concreteStructure(model, structure) };
  const opened = model.entries.has(entry) ? activateRoot(model, start, entry, arrival, members).configuration : openRootComposite(model, start, entry, arrival, members);
  assertArrivals(start, opened, members);
  return opened;
}

function openRootComposite(model: GraphModel, start: Configuration, entry: Id, arrival: EntrySelection, members: readonly ConcreteMember[]): Configuration {
  const vertex = model.vertices.get(entry);
  if (vertex?.kind === "composite" && vertex.journey === undefined) return activateComposite(model, start, entry, arrival, members).configuration;
  return unsupported(`${entry} is neither a JourneyEntry nor a CompositeState outside every Journey; it cannot be opened`);
}

type JourneyStart = Readonly<{ journey: Id; entry: Id; parentScope?: OccurrenceId; path: readonly Id[]; arrival: EntrySelection; members: readonly ConcreteMember[]; invokedFrom?: InvocationOrigin }>;

function activateJourney(model: GraphModel, start: Configuration, input: JourneyStart): Activation {
  const [id, allocated] = allocate(start);
  const [vertexOccurrence, configuration] = allocate(allocated);
  const vertex = model.entries.get(input.entry)!.state;
  const occurrence: JourneyOccurrence = { id, journey: input.journey, entry: input.entry, vertex, vertexOccurrence, status: "active", ...(input.parentScope ? { parentScope: input.parentScope } : {}), ...(input.invokedFrom ? { invokedFrom: input.invokedFrom } : {}) };
  const current = identifyArrival(model, withJourney(configuration, occurrence), occurrence, input.members);
  return { configuration: enterVertex(model, current, journeyOccurrence(current, id), none, input.path, input.arrival, input.members), occurrence: id };
}

/** Identity is established only while entering a stay, from expected arrival information or an authorized endpoint. */
function identifyArrival(model: GraphModel, configuration: Configuration, occurrence: JourneyOccurrence, members: readonly ConcreteMember[]): Configuration {
  const collection = collectionOf(model, occurrence.vertex);
  if (!collection) return configuration;
  const scope = scopeOf(configuration, occurrence);
  const expected = arrivalMembers(configuration.structure, occurrence.entry, scope);
  const selected = members.filter((member) => member.collection === collection.id && sameScope(member.scope, scope));
  if (selected.length > 1) unsupported(`Ambiguous arrival members for ${collection.id}`);
  const member = selected[0] ?? (expected?.length === 1 ? expected[0] : undefined);
  if (!member) return configuration;
  if (selected.length && !expected?.some((item) => sameMember(item, member))) unsupported(`Unauthorized arrival member ${member.key} of ${collection.id}`);
  return withJourney(configuration, { ...occurrence, member });
}

/** A proposal cannot attach selections to retained stays, unrelated scopes or unused collection arrivals. */
export function assertArrivals(before: Configuration, after: Configuration, members: readonly ConcreteMember[]): void {
  for (const member of members) {
    const entered = [...after.journeys.values()].some((item) => before.journeys.get(item.id)?.vertexOccurrence !== item.vertexOccurrence && sameMember(item.member, member));
    if (!entered) unsupported(`Unused or stale arrival member ${member.key} of ${member.collection}`);
  }
}

/** Opens the scope of a vertex just entered: a CompositeState activates every child Journey. */
function enterVertex(model: GraphModel, configuration: Configuration, occurrence: JourneyOccurrence, selection: EntrySelection, path: readonly Id[], arrival: EntrySelection = none, members: readonly ConcreteMember[] = []): Configuration {
  if (model.vertices.get(occurrence.vertex)?.kind !== "composite") return configuration;
  return openComposite(model, configuration, { composite: occurrence.vertex, id: occurrence.vertexOccurrence, parentJourney: occurrence.id, path, selection, arrival, members });
}

type CompositeStart = Readonly<{ composite: Id; id: OccurrenceId; parentJourney?: OccurrenceId; path: readonly Id[]; selection: EntrySelection; arrival: EntrySelection; members: readonly ConcreteMember[] }>;

function openComposite(model: GraphModel, configuration: Configuration, input: CompositeStart): Configuration {
  const vertex = model.vertices.get(input.composite)!;
  if (vertex.kind !== "composite") return configuration;
  if (input.path.includes(vertex.id)) unsupported(`Recursive CompositeState activation: ${[...input.path, vertex.id].join(" -> ")}`);
  if (input.path.length >= maxDepth) unsupported(`CompositeState nesting exceeds ${maxDepth} levels at ${vertex.id}`);
  let current = withComposite(configuration, { id: input.id, composite: vertex.id, ...(input.parentJourney ? { parentJourney: input.parentJourney } : {}), children: [] });
  const children: OccurrenceId[] = [];
  for (const child of [...vertex.subjourneys].sort()) {
    const entry = childEntry(model, child, new Map([...input.arrival, ...input.selection]));
    const activation = activateJourney(model, current, { journey: child, entry, parentScope: input.id, path: [...input.path, vertex.id], arrival: input.arrival, members: input.members });
    current = activation.configuration;
    children.push(activation.occurrence);
  }
  return withComposite(current, { id: input.id, composite: vertex.id, ...(input.parentJourney ? { parentJourney: input.parentJourney } : {}), children });
}

/** Removes every scope nested in a vertex occurrence, keeping the vertex's own Journey occurrence. */
export function removeNested(configuration: Configuration, vertexOccurrence: OccurrenceId): Configuration {
  const nested = nestedIn(configuration, vertexOccurrence);
  const journeys = new Map([...configuration.journeys].filter(([id]) => !nested.journeys.includes(id)));
  const composites = new Map([...configuration.composites].filter(([id]) => !nested.composites.includes(id)));
  return { ...configuration, journeys, composites };
}

/** Removes a Journey occurrence and everything inside it. */
export function removeJourney(configuration: Configuration, id: OccurrenceId): Configuration {
  const occurrence = journeyOccurrence(configuration, id);
  const removed = removeNested(configuration, occurrence.vertexOccurrence);
  return { ...removed, journeys: new Map([...removed.journeys].filter(([key]) => key !== id)) };
}

export type VertexChange = Readonly<{ vertex: Id; entry?: Id; selection?: EntrySelection; member?: ConcreteMember; arrivals?: readonly ConcreteMember[] }>;

/**
 * Leaves the current vertex and enters `vertex`, even when it is the same vertex: the Journey occurrence stays, the
 * old nested scopes go, and the new vertex gets a fresh identity and fresh nested scopes.
 */
export function replaceVertex(model: GraphModel, configuration: Configuration, id: OccurrenceId, change: VertexChange): Configuration {
  const occurrence = journeyOccurrence(configuration, id);
  const [vertexOccurrence, allocated] = allocate(removeNested(configuration, occurrence.vertexOccurrence));
  const { member: _member, ...previous } = occurrence;
  const member = change.member;
  const next: JourneyOccurrence = { ...previous, vertex: change.vertex, vertexOccurrence, entry: change.entry ?? occurrence.entry, ...(member ? { member } : {}) };
  const current = change.entry !== undefined && member === undefined ? identifyArrival(model, withJourney(allocated, next), next, change.arrivals ?? []) : withJourney(allocated, next);
  return enterVertex(model, current, journeyOccurrence(current, id), change.selection ?? none, scopePath(allocated, next), none, change.arrivals);
}

/** Selects `vertex` as current: a vertex that is already current is kept with its nested scopes. */
export function selectVertex(model: GraphModel, configuration: Configuration, id: OccurrenceId, change: VertexChange): Configuration {
  const occurrence = journeyOccurrence(configuration, id);
  if (occurrence.vertex !== change.vertex) return replaceVertex(model, configuration, id, change);
  return change.entry === undefined ? configuration : withJourney(configuration, { ...occurrence, entry: change.entry });
}

/** A child Journey reaches one of its exits: it is exited, its siblings are untouched. */
export function exitJourney(configuration: Configuration, id: OccurrenceId, exit: Id): Configuration {
  const occurrence = journeyOccurrence(configuration, id);
  const [vertexOccurrence, allocated] = allocate(removeNested(configuration, occurrence.vertexOccurrence));
  const { member: _member, ...previous } = occurrence;
  return withJourney(allocated, { ...previous, vertex: exit, vertexOccurrence, status: "exited" });
}

/** The CompositeStates enclosing an occurrence, outermost first, for recursion detection. */
function scopePath(configuration: Configuration, occurrence: JourneyOccurrence): Id[] {
  return containment(configuration, occurrence.id).flatMap((item) => configuration.composites.get(item.parentScope ?? "")?.composite ?? []).reverse();
}
