// Scope lifecycle primitives shared by every movement rule: activating a Journey with all children of a current
// CompositeState, replacing or keeping a vertex, a child reaching an exit, and removing a whole subtree.
import { unsupported } from "../document.js";
import type { Id, UjgModel } from "../model/model.js";
import {
  allocate, emptyConfiguration, containment, journeyOccurrence, nestedIn, withComposite, withJourney,
  type Configuration, type JourneyOccurrence, type OccurrenceId
} from "./configuration.js";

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
export function childEntry(model: UjgModel, journeyId: Id, selection: EntrySelection = none): Id {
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
export function activateRoot(model: UjgModel, configuration: Configuration, entry: Id, arrival: EntrySelection = none): Activation {
  const journey = model.entries.get(entry)?.journey;
  if (journey === undefined) throw new Error(`No JourneyEntry ${entry}`);
  return activateJourney(model, configuration, { journey, entry, path: [], arrival });
}

/** A CompositeState that no Journey owns, activated as a root scope with all its children. */
export function activateComposite(model: UjgModel, configuration: Configuration, composite: Id, arrival: EntrySelection = none): Activation {
  const vertex = model.vertices.get(composite);
  if (vertex?.kind !== "composite" || vertex.journey !== undefined) throw new Error(`${composite} is not a CompositeState outside every Journey`);
  const [id, allocated] = allocate(configuration);
  return { configuration: openComposite(model, allocated, { composite, id, path: [], selection: none, arrival }), occurrence: id };
}

type JourneyStart = Readonly<{ journey: Id; entry: Id; parentScope?: OccurrenceId; path: readonly Id[]; arrival: EntrySelection }>;

function activateJourney(model: UjgModel, start: Configuration, input: JourneyStart): Activation {
  const [id, allocated] = allocate(start);
  const [vertexOccurrence, configuration] = allocate(allocated);
  const vertex = model.entries.get(input.entry)!.state;
  const occurrence: JourneyOccurrence = { id, journey: input.journey, entry: input.entry, vertex, vertexOccurrence, status: "active", ...(input.parentScope ? { parentScope: input.parentScope } : {}) };
  return { configuration: enterVertex(model, withJourney(configuration, occurrence), occurrence, none, input.path, input.arrival), occurrence: id };
}

/** Opens the scope of a vertex just entered: a CompositeState activates every child Journey. */
function enterVertex(model: UjgModel, configuration: Configuration, occurrence: JourneyOccurrence, selection: EntrySelection, path: readonly Id[], arrival: EntrySelection = none): Configuration {
  if (model.vertices.get(occurrence.vertex)?.kind !== "composite") return configuration;
  return openComposite(model, configuration, { composite: occurrence.vertex, id: occurrence.vertexOccurrence, parentJourney: occurrence.id, path, selection, arrival });
}

type CompositeStart = Readonly<{ composite: Id; id: OccurrenceId; parentJourney?: OccurrenceId; path: readonly Id[]; selection: EntrySelection; arrival: EntrySelection }>;

function openComposite(model: UjgModel, configuration: Configuration, input: CompositeStart): Configuration {
  const vertex = model.vertices.get(input.composite)!;
  if (vertex.kind !== "composite") return configuration;
  if (input.path.includes(vertex.id)) unsupported(`Recursive CompositeState activation: ${[...input.path, vertex.id].join(" -> ")}`);
  if (input.path.length >= maxDepth) unsupported(`CompositeState nesting exceeds ${maxDepth} levels at ${vertex.id}`);
  let current = configuration;
  const children: OccurrenceId[] = [];
  for (const child of [...vertex.subjourneys].sort()) {
    const entry = childEntry(model, child, new Map([...input.arrival, ...input.selection]));
    const activation = activateJourney(model, current, { journey: child, entry, parentScope: input.id, path: [...input.path, vertex.id], arrival: input.arrival });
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

export type VertexChange = Readonly<{ vertex: Id; entry?: Id; selection?: EntrySelection }>;

/**
 * Leaves the current vertex and enters `vertex`, even when it is the same vertex: the Journey occurrence stays, the
 * old nested scopes go, and the new vertex gets a fresh identity and fresh nested scopes.
 */
export function replaceVertex(model: UjgModel, configuration: Configuration, id: OccurrenceId, change: VertexChange): Configuration {
  const occurrence = journeyOccurrence(configuration, id);
  const [vertexOccurrence, allocated] = allocate(removeNested(configuration, occurrence.vertexOccurrence));
  const next: JourneyOccurrence = { ...occurrence, vertex: change.vertex, vertexOccurrence, entry: change.entry ?? occurrence.entry };
  return enterVertex(model, withJourney(allocated, next), next, change.selection ?? none, scopePath(allocated, next));
}

/** Selects `vertex` as current: a vertex that is already current is kept with its nested scopes. */
export function selectVertex(model: UjgModel, configuration: Configuration, id: OccurrenceId, change: VertexChange): Configuration {
  const occurrence = journeyOccurrence(configuration, id);
  if (occurrence.vertex !== change.vertex) return replaceVertex(model, configuration, id, change);
  return change.entry === undefined ? configuration : withJourney(configuration, { ...occurrence, entry: change.entry });
}

/** A child Journey reaches one of its exits: it is exited, its siblings are untouched. */
export function exitJourney(configuration: Configuration, id: OccurrenceId, exit: Id): Configuration {
  const occurrence = journeyOccurrence(configuration, id);
  const [vertexOccurrence, allocated] = allocate(removeNested(configuration, occurrence.vertexOccurrence));
  return withJourney(allocated, { ...occurrence, vertex: exit, vertexOccurrence, status: "exited" });
}

/** The CompositeStates enclosing an occurrence, outermost first, for recursion detection. */
function scopePath(configuration: Configuration, occurrence: JourneyOccurrence): Id[] {
  return containment(configuration, occurrence.id).flatMap((item) => configuration.composites.get(item.parentScope ?? "")?.composite ?? []).reverse();
}

/** What an independent arrival activates: a JourneyEntry, or a CompositeState no Journey owns, with child entries. */
export type OpenRef = Readonly<{ entry: Id; select?: Readonly<Record<Id, Id>> }>;

/** Zero-based proposal index and ordinal among the independent opens in that proposal. */
export type OpenPosition = Readonly<{ proposalIndex: number; openIndex: number }>;

export function openConfiguration(model: UjgModel, open: OpenRef): Configuration {
  const select = new Map(Object.entries(open.select ?? {}));
  if (model.entries.has(open.entry)) return activateRoot(model, emptyConfiguration, open.entry, select).configuration;
  if (model.vertices.get(open.entry)?.kind === "composite" && model.vertices.get(open.entry)!.journey === undefined) {
    return activateComposite(model, emptyConfiguration, open.entry, select).configuration;
  }
  return unsupported(`${open.entry} is neither a JourneyEntry nor a CompositeState outside every Journey; it cannot be opened`);
}
