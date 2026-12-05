// Scope lifecycle primitives shared by every movement rule: activating a Journey with all children of a current
// CompositeState, replacing or keeping a vertex, a child reaching an exit, and removing a whole subtree.
import { unsupported } from "../document.js";
import type { Id, UjgModel } from "../model/model.js";
import {
  allocate, journeyOccurrence, nestedIn, withComposite, withJourney,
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

/** A root Journey occurrence at an entry, with every scope its entry State opens. */
export function activateRoot(model: UjgModel, configuration: Configuration, entry: Id): Activation {
  const journey = model.entries.get(entry)?.journey;
  if (journey === undefined) throw new Error(`No JourneyEntry ${entry}`);
  return activateJourney(model, configuration, { journey, entry, selection: none, path: [] });
}

type JourneyStart = Readonly<{ journey: Id; entry: Id; parentScope?: OccurrenceId; selection: EntrySelection; path: readonly Id[] }>;

function activateJourney(model: UjgModel, start: Configuration, input: JourneyStart): Activation {
  const [id, allocated] = allocate(start);
  const [vertexOccurrence, configuration] = allocate(allocated);
  const vertex = model.entries.get(input.entry)!.state;
  const occurrence: JourneyOccurrence = { id, journey: input.journey, entry: input.entry, vertex, vertexOccurrence, status: "active", ...(input.parentScope ? { parentScope: input.parentScope } : {}) };
  return { configuration: enterVertex(model, withJourney(configuration, occurrence), occurrence, input.selection, input.path), occurrence: id };
}

/** Opens the scope of a vertex just entered: a CompositeState activates every child Journey. */
function enterVertex(model: UjgModel, configuration: Configuration, occurrence: JourneyOccurrence, selection: EntrySelection, path: readonly Id[]): Configuration {
  const vertex = model.vertices.get(occurrence.vertex);
  if (vertex?.kind !== "composite") return configuration;
  if (path.includes(vertex.id)) unsupported(`Recursive CompositeState activation: ${[...path, vertex.id].join(" -> ")}`);
  if (path.length >= maxDepth) unsupported(`CompositeState nesting exceeds ${maxDepth} levels at ${vertex.id}`);
  let current = configuration;
  const children: OccurrenceId[] = [];
  for (const child of [...vertex.subjourneys].sort()) {
    const entry = childEntry(model, child, selection);
    const activation = activateJourney(model, current, { journey: child, entry, parentScope: occurrence.vertexOccurrence, selection: none, path: [...path, vertex.id] });
    current = activation.configuration;
    children.push(activation.occurrence);
  }
  return withComposite(current, { id: occurrence.vertexOccurrence, composite: vertex.id, parentJourney: occurrence.id, children });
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
  const path: Id[] = [];
  for (let scope = occurrence.parentScope; scope !== undefined; ) {
    const composite = configuration.composites.get(scope);
    if (!composite) break;
    path.unshift(composite.composite);
    scope = configuration.journeys.get(composite.parentJourney)?.parentScope;
  }
  return path;
}
