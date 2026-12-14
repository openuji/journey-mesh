// The occurrence tree: every active Journey has its own current vertex and identity, and a current CompositeState
// holds one occurrence of each child Journey. Identities come from a counter and are never reused.
import type { Id } from "../modules/core.js";
import type { ConcreteStructure } from "./concrete.js";
import type { MemberKey } from "./position.js";

export type OccurrenceId = string;

/** The InvokingTransition and suspended source vertex occurrence that started an invoked Journey. */
export type InvocationOrigin = Readonly<{ edge: Id; source: OccurrenceId }>;

export type JourneyOccurrence = Readonly<{
  id: OccurrenceId;
  /** The CompositeState occurrence this Journey is a child of; absent for a root Journey. */
  parentScope?: OccurrenceId;
  /** Set on an invoked Journey occurrence; its source vertex stay is suspended while this occurrence stays current. */
  invokedFrom?: InvocationOrigin;
  journey: Id;
  /** The entry context the Journey was entered or last selected through. */
  entry: Id;
  vertex: Id;
  /** Identity of this stay at `vertex`: a new one each time the vertex is entered. */
  vertexOccurrence: OccurrenceId;
  /** The concrete member this stay is at, when one is established; the tree says where that member lies. */
  member?: MemberKey;
  status: "active" | "exited";
}>;

/**
 * A current CompositeState, identified by its vertex occurrence; its children have no order. A CompositeState that no
 * Journey owns can be a root scope, without a parent Journey.
 */
export type CompositeOccurrence = Readonly<{
  id: OccurrenceId;
  composite: Id;
  parentJourney?: OccurrenceId;
  children: readonly OccurrenceId[];
}>;

export type Configuration = Readonly<{
  journeys: ReadonlyMap<OccurrenceId, JourneyOccurrence>;
  composites: ReadonlyMap<OccurrenceId, CompositeOccurrence>;
  /** The next identity to allocate. */
  next: number;
  structure?: ConcreteStructure;
}>;

const refused = { value: (): never => { throw new TypeError("A configuration does not change: opening and applying give another one"); } };
const mapWrites = { set: refused, delete: refused, clear: refused } satisfies Record<Exclude<keyof Map<unknown, unknown> & string, keyof ReadonlyMap<unknown, unknown>>, PropertyDescriptor>;
const closedMap: object = Object.create(Map.prototype, mapWrites);

/** `configuration` itself, closed to writing: what was evaluated of it, or calculated once for every caller, stays true. */
export function sealed(configuration: Configuration): Configuration {
  for (const occurrences of [configuration.journeys, configuration.composites]) {
    for (const occurrence of occurrences.values()) for (const part of [occurrence, ...Object.values(occurrence)]) Object.freeze(part);
    Object.freeze(Object.setPrototypeOf(occurrences, closedMap));
  }
  return Object.freeze(configuration);
}

export const emptyConfiguration = sealed({ journeys: new Map(), composites: new Map(), next: 1 });

/** The order in which an identity was allocated. */
export const allocationOrder = (id: OccurrenceId) => Number(id.slice(1));

/** A fresh identity and the configuration that has used it. */
export function allocate(configuration: Configuration): readonly [OccurrenceId, Configuration] {
  return [`o${configuration.next}`, { ...configuration, next: configuration.next + 1 }];
}

export function withJourney(configuration: Configuration, occurrence: JourneyOccurrence): Configuration {
  return { ...configuration, journeys: new Map([...configuration.journeys, [occurrence.id, Object.freeze(occurrence)]]) };
}

export function withComposite(configuration: Configuration, occurrence: CompositeOccurrence): Configuration {
  return { ...configuration, composites: new Map([...configuration.composites, [occurrence.id, Object.freeze(occurrence)]]) };
}

export function journeyOccurrence(configuration: Configuration, id: OccurrenceId): JourneyOccurrence {
  const found = configuration.journeys.get(id);
  if (!found) throw new Error(`No Journey occurrence ${id} in the configuration`);
  return found;
}

/** The Journey occurrence at the suspended source stay of an invoked one, if it is invoked. */
export const invokingSource = (configuration: Configuration, invoked: JourneyOccurrence): JourneyOccurrence | undefined =>
  invoked.invokedFrom === undefined ? undefined : [...configuration.journeys.values()].find((item) => item.vertexOccurrence === invoked.invokedFrom!.source);

/** The Journey occurrence whose current CompositeState holds `current`: containment, never invocation. */
function containerOf(configuration: Configuration, current: JourneyOccurrence): JourneyOccurrence | undefined {
  const parent = current.parentScope === undefined ? undefined : configuration.composites.get(current.parentScope)?.parentJourney;
  return parent === undefined ? undefined : configuration.journeys.get(parent);
}

const parentOf = (configuration: Configuration, current: JourneyOccurrence): JourneyOccurrence | undefined =>
  current.parentScope === undefined ? invokingSource(configuration, current) : containerOf(configuration, current);

/** `id` and every Journey occurrence `up` leads to from it, nearest first. */
function chain(configuration: Configuration, id: OccurrenceId, up: typeof parentOf): readonly JourneyOccurrence[] {
  const found = [journeyOccurrence(configuration, id)];
  for (let current = up(configuration, found[0]!); current; current = up(configuration, current)) found.push(current);
  return found;
}

/** The Journey occurrences from `id` up to the root scope that contains it; it never crosses an invocation. */
export const containment = (configuration: Configuration, id: OccurrenceId) => chain(configuration, id, containerOf);

/** The Journey occurrences from `id` up to its root, each with the CompositeState or invocation it sits in. */
export const ancestry = (configuration: Configuration, id: OccurrenceId) => chain(configuration, id, parentOf);

/** Every Journey and CompositeState occurrence `occurrence` lies within, itself included. */
export const scopesOf = (configuration: Configuration, occurrence: OccurrenceId): ReadonlySet<OccurrenceId | undefined> =>
  new Set(ancestry(configuration, occurrence).flatMap((item) => [item.id, item.parentScope]));

/** Whether `occurrence` lies within `scope` (a Journey or CompositeState occurrence). */
export const withinScope = (configuration: Configuration, occurrence: OccurrenceId, scope: OccurrenceId): boolean =>
  scopesOf(configuration, occurrence).has(scope);

/** Journey occurrences that are current, not exited. */
export const activeJourneys = (configuration: Configuration): readonly JourneyOccurrence[] =>
  [...configuration.journeys.values()].filter((item) => item.status === "active");

/** The occurrence of the child Journey `journey` beside `source`, in the source's own CompositeState occurrence. */
export function siblingOf(configuration: Configuration, source: JourneyOccurrence, journey: Id): JourneyOccurrence | undefined {
  const scope = source.parentScope === undefined ? undefined : configuration.composites.get(source.parentScope);
  return scope?.children.map((id) => journeyOccurrence(configuration, id)).find((child) => child.journey === journey && child.id !== source.id);
}

/** Every current occurrence of the CompositeState `composite`. */
export const compositeOccurrences = (configuration: Configuration, composite: Id): readonly CompositeOccurrence[] =>
  [...configuration.composites.values()].filter((item) => item.composite === composite);

/** Active Journey occurrences whose current vertex is not a CompositeState and not in `suspended`. */
export function currentLeaves(configuration: Configuration, suspended: ReadonlySet<OccurrenceId>): readonly JourneyOccurrence[] {
  return activeJourneys(configuration).filter((item) => !suspended.has(item.vertexOccurrence) && !configuration.composites.has(item.vertexOccurrence));
}

/** Every Journey and CompositeState occurrence inside a vertex occurrence, the vertex excluded. */
export function nestedIn(configuration: Configuration, vertexOccurrence: OccurrenceId): Readonly<{ journeys: OccurrenceId[]; composites: OccurrenceId[] }> {
  const composite = configuration.composites.get(vertexOccurrence);
  if (!composite) return { journeys: [], composites: [] };
  const journeys = [...composite.children];
  const composites = [composite.id];
  for (const child of composite.children) {
    const nested = nestedIn(configuration, journeyOccurrence(configuration, child).vertexOccurrence);
    journeys.push(...nested.journeys);
    composites.push(...nested.composites);
  }
  return { journeys, composites };
}

/** An occurrence's Journeys from the root: stable across fresh identities and serialization, unlike the identity. */
export const journeyPath = (configuration: Configuration, id: OccurrenceId) => ancestry(configuration, id).map((item) => item.journey).reverse().join(" / ");
