// The occurrence tree: every active Journey has its own current vertex and identity, and a current CompositeState
// holds one occurrence of each child Journey. Identities come from a counter and are never reused.
import type { Id } from "../model/model.js";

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
  status: "active" | "exited";
}>;

/**
 * An active semantic constraint on the configuration that must complete before movements outside its scope, session
 * openings, arrivals or termination are permitted.
 */
export type ActiveConstraint = Readonly<{ scope: OccurrenceId; description: string }>;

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
}>;

export const emptyConfiguration: Configuration = Object.freeze({ journeys: new Map(), composites: new Map(), next: 1 });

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

const suspendedBy = (configuration: Configuration, vertexOccurrence: OccurrenceId): JourneyOccurrence | undefined =>
  [...configuration.journeys.values()].find((item) => item.invokedFrom?.source === vertexOccurrence);

const invokingSource = (configuration: Configuration, invoked: JourneyOccurrence): JourneyOccurrence | undefined =>
  invoked.invokedFrom === undefined ? undefined : [...configuration.journeys.values()].find((item) => item.vertexOccurrence === invoked.invokedFrom!.source);

/** Whether `occurrence` is active and currently permitted to originate movements. */
export const canMove = (configuration: Configuration, occurrence: JourneyOccurrence): boolean =>
  occurrence.status === "active" && suspendedBy(configuration, occurrence.vertexOccurrence) === undefined;

/** Why leaving `vertexOccurrence` (or removing scopes nested inside it) is forbidden, if a constraint blocks it. */
export function cannotLeave(configuration: Configuration, vertexOccurrence: OccurrenceId): string | undefined {
  const affected = [vertexOccurrence, ...nestedIn(configuration, vertexOccurrence).journeys.map((id) => journeyOccurrence(configuration, id).vertexOccurrence)];
  const blocked = affected.map((vertex) => suspendedBy(configuration, vertex)).find((item) => item !== undefined);
  if (!blocked) return undefined;
  const source = invokingSource(configuration, blocked);
  return `leaving suspended source ${source?.id ?? blocked.invokedFrom!.source} while invocation ${blocked.invokedFrom!.edge} (${blocked.id}) is active is not supported`;
}

/** The active completion constraint on `configuration`, if any. */
export function activeConstraint(configuration: Configuration): ActiveConstraint | undefined {
  const invoked = [...configuration.journeys.values()].find((item) => item.invokedFrom !== undefined);
  if (!invoked) return undefined;
  return Object.freeze({ scope: invoked.id, description: `invocation ${invoked.invokedFrom!.edge} (${invoked.id})` });
}

function parentOf(configuration: Configuration, current: JourneyOccurrence): JourneyOccurrence | undefined {
  if (current.parentScope !== undefined) {
    const scope = configuration.composites.get(current.parentScope);
    return scope?.parentJourney === undefined ? undefined : configuration.journeys.get(scope.parentJourney);
  }
  return invokingSource(configuration, current);
}

/** The Journey occurrences from `id` up to its root, each with the CompositeState or invocation it sits in. */
export function ancestry(configuration: Configuration, id: OccurrenceId): readonly JourneyOccurrence[] {
  const chain: JourneyOccurrence[] = [];
  for (let current: JourneyOccurrence | undefined = journeyOccurrence(configuration, id); current; current = parentOf(configuration, current)) chain.push(current);
  return chain;
}

/** Whether `occurrence` lies within `scope` (a Journey or CompositeState occurrence). */
export const withinScope = (configuration: Configuration, occurrence: OccurrenceId, scope: OccurrenceId): boolean =>
  ancestry(configuration, occurrence).some((item) => item.id === scope || item.parentScope === scope);

/** Active, movable Journey occurrences whose current vertex is not a CompositeState occurrence: the current leaves. */
export function currentLeaves(configuration: Configuration): readonly JourneyOccurrence[] {
  return [...configuration.journeys.values()].filter((item) => canMove(configuration, item) && !configuration.composites.has(item.vertexOccurrence));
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
