import { sameMember, positionOf, type ConcretePosition } from "./concrete.js";
// Invocations: what an active one holds until it completes or is cancelled, how it completes, and the verification that
// an applied movement gave every active invocation the outcome the Graph declares for it.
import { unsupported } from "../errors.js";
import type { Id } from "../modules/core.js";
import type { GraphCandidate } from "./candidates.js";
import {
  allocationOrder, ancestry, containment, currentLeaves, invokingSource, nestedIn,
  type Configuration, type JourneyOccurrence, type OccurrenceId
} from "./configuration.js";
import { exitTransitions } from "./edges.js";
import type { GraphModel } from "./model.js";
import { unauthorized, type Movement, type Situation } from "./movement.js";
import { childEntry } from "./scope.js";

const invocationName = (invoked: JourneyOccurrence) => `invocation ${invoked.invokedFrom!.edge} (${invoked.id})`;

/**
 * What an active invocation holds until it completes or is cancelled: the suspended source stay neither originates
 * movements nor may be mutated, and the CompositeStates retained around it take no parent movement. Everything else,
 * inside or outside the invoked Journey, stays as available as without it.
 */
export type Suspension = Readonly<{ scope: OccurrenceId; stay: OccurrenceId; retained: readonly OccurrenceId[]; description: string }>;

export function suspensionsOf(configuration: Configuration): readonly Suspension[] {
  return [...configuration.journeys.values()].filter((item) => item.invokedFrom !== undefined).map((invoked) => {
    const source = invokingSource(configuration, invoked);
    return {
      scope: invoked.id, stay: invoked.invokedFrom!.source,
      retained: source ? containment(configuration, source.id).flatMap((item) => item.parentScope ?? []) : [],
      description: invocationName(invoked)
    };
  });
}

/** Active non-composite leaves, except the stays that active invocations suspend. */
export const observableLeaves = (configuration: Configuration): readonly JourneyOccurrence[] =>
  currentLeaves(configuration, new Set(suspensionsOf(configuration).map(({ stay }) => stay)));

/** Recorded when a movement exits an invoked Journey and returns to its suspended source stay. */
export type InvocationReturn = Readonly<{ edge: Id; source: OccurrenceId; exit: Id; selectedEntry?: Id; position?: ConcretePosition }>;

/**
 * The JourneyExit by which `candidate` completes the invocation of `invoked`: that occurrence takes a declared local
 * Transition from its current vertex to one of its Journey's exits. The Graph and the configuration alone decide it.
 */
function completingExit(model: GraphModel, invoked: JourneyOccurrence, candidate: GraphCandidate): Id | undefined {
  if (candidate.source !== invoked.id) return undefined;
  return exitTransitions(model, invoked.journey).find((edge) => edge.id === candidate.edge && edge.from === invoked.vertex && edge.to === candidate.target)?.to;
}

/** The invocation `candidate` legitimately completed: its invoked occurrence is gone and the source stay remains. */
export function returnedInvocation(model: GraphModel, candidate: GraphCandidate, before: Configuration, after: Configuration): InvocationReturn | undefined {
  const source = before.journeys.get(candidate.source);
  if (!source?.invokedFrom || after.journeys.has(source.id) || !invokingSource(after, source)) return undefined;
  const exit = completingExit(model, source, candidate);
  const retained = invokingSource(before, source)!;
  const position = positionOf(before, retained);
  const concrete = retained.member || position.scope.some((part) => part.member !== undefined);
  const selector = model.entryTransitions.get(source.invokedFrom.edge)?.entrySelector;
  return exit === undefined ? undefined : Object.freeze({ edge: source.invokedFrom.edge, source: source.invokedFrom.source, exit,
    ...(concrete ? { position } : {}), ...(selector ? { selectedEntry: source.entry } : {}) });
}

const sameRetainedSource = (suspended: JourneyOccurrence, after: JourneyOccurrence | undefined) =>
  after?.journey === suspended.journey && after.vertexOccurrence === suspended.vertexOccurrence && after.status === "active" && sameMember(after.member, suspended.member);

/** Whether `after` still holds every CompositeState around `source`, each current in the Journey that owns it. */
const keepsRetainedScope = (before: Configuration, after: Configuration, source: JourneyOccurrence) =>
  containment(before, source.id).flatMap((item) => item.parentScope ?? []).every((id) => {
    const { composite, parentJourney } = before.composites.get(id)!;
    return after.composites.get(id)?.composite === composite && (parentJourney === undefined || (after.journeys.get(parentJourney)?.vertexOccurrence === id
      && sameMember(before.journeys.get(parentJourney)?.member, after.journeys.get(parentJourney)?.member)));
  });

const sameInvocation = (invoked: JourneyOccurrence, after: JourneyOccurrence) =>
  after.journey === invoked.journey && after.status === "active"
    && after.invokedFrom?.edge === invoked.invokedFrom!.edge && after.invokedFrom?.source === invoked.invokedFrom!.source;

/** The root scope an occurrence lies in: its outermost containing Journey, or its unowned root CompositeState. */
function rootOf(configuration: Configuration, id: OccurrenceId): OccurrenceId {
  const root = containment(configuration, id).at(-1)!;
  return root.parentScope ?? root.id;
}

/**
 * The departure a movement makes, if the Graph authorizes one: its entry, what it leaves from where it is taken upward,
 * through containment and through each retained source, and the invocations that cancels. Nothing calculated from the
 * movement is consulted.
 */
function departureOf(situation: Situation, movement: Movement) {
  if (movement.kind !== "depart" || unauthorized(situation, movement)) return undefined;
  const leaving = ancestry(situation.before, movement.occurrence);
  return { entry: movement.entry!, leaving, cancelled: leaving.filter((item) => item.invokedFrom) };
}
type Departure = NonNullable<ReturnType<typeof departureOf>>;

/**
 * Whether the occurrence's current vertex holds exactly what the Graph gives it: each child of a CompositeState, linked
 * both ways, else nothing.
 */
function holdsScopeOf(model: GraphModel, configuration: Configuration, item: JourneyOccurrence): boolean {
  const vertex = model.vertices.get(item.vertex);
  const held = configuration.composites.get(item.vertexOccurrence);
  if (vertex?.kind !== "composite") return held === undefined;
  if (held?.composite !== item.vertex || held.parentJourney !== item.id) return false;
  const children = held.children.map((id) => configuration.journeys.get(id));
  return children.length === vertex.subjourneys.length
    && vertex.subjourneys.every((journey) => children.some((child) => child?.journey === journey && child.parentScope === item.vertexOccurrence));
}

/** Whether a Journey occurrence stands as activation at `entry` leaves it. */
function activatedAt(model: GraphModel, configuration: Configuration, item: JourneyOccurrence, entry: Id): boolean {
  const declared = model.entries.get(entry);
  return item.status === "active" && !item.invokedFrom && item.entry === entry
    && declared?.journey === item.journey && declared.state === item.vertex && holdsScopeOf(model, configuration, item);
}

/**
 * How a result falls short of a departure's arrival: what is new is one root occurrence activated at the declared entry,
 * with exactly the scope it opens, under identities this movement allocated.
 */
function arrivalBreach(model: GraphModel, before: Configuration, after: Configuration, entry: Id): string | undefined {
  const missed = `would not arrive at ${entry}`;
  const journeys = [...after.journeys.values()].filter((item) => !before.journeys.has(item.id));
  const destination = journeys.find((item) => item.parentScope === undefined);
  const entryOf = (item: JourneyOccurrence) => (item === destination ? entry : childEntry(model, item.journey));
  if (!destination || !journeys.every((item) => activatedAt(model, after, item, entryOf(item)))) return missed;
  const scope = nestedIn(after, destination.vertexOccurrence);
  const opened = new Set([destination.id, ...scope.journeys]);
  const composites = [...after.composites.keys()].filter((id) => !before.composites.has(id));
  if (opened.size !== journeys.length || !journeys.every((item) => opened.has(item.id)) || !composites.every((id) => scope.composites.includes(id))) return missed;
  const identities = journeys.flatMap((item) => [item.id, item.vertexOccurrence]);
  const fresh = new Set(identities).size === identities.length
    && identities.every((id) => allocationOrder(id) >= before.next && allocationOrder(id) < after.next);
  return fresh ? undefined : `would reuse an occurrence identity on arriving at ${entry}`;
}

/** Each Journey and CompositeState occurrence of `before`, with its root scope and what `after` still holds of it. */
const outcomes = (before: Configuration, after: Configuration) => [
  ...[...before.journeys.values()].map((occurrence) => ({ occurrence, root: rootOf(before, occurrence.id), kept: after.journeys.get(occurrence.id) })),
  ...[...before.composites.values()].map((occurrence) => ({
    occurrence, root: occurrence.parentJourney === undefined ? occurrence.id : rootOf(before, occurrence.parentJourney), kept: after.composites.get(occurrence.id)
  }))
];

/**
 * How a result falls short of a departure that cancels invocations: the root scope of everything it leaves goes whole,
 * everything else stays as it was, and the departure arrives at its entry.
 */
function cancellationBreach({ model, before }: Situation, after: Configuration, { entry, leaving, cancelled }: Departure): string | undefined {
  if (!cancelled.length) return undefined;
  const cancelling = `cancelling ${cancelled.map(invocationName).join(" and ")}`;
  const left = new Set(leaving.map((item) => rootOf(before, item.id)));
  for (const { occurrence, root, kept } of outcomes(before, after)) {
    if (left.has(root) && kept) return `would keep ${occurrence.id}, which ${cancelling} leaves`;
    if (!left.has(root) && kept !== occurrence) return `would change ${occurrence.id}, which ${cancelling} does not leave`;
  }
  const arrival = arrivalBreach(model, before, after, entry);
  return arrival && `${arrival} while ${cancelling}`;
}

/** How a result breaks what the Graph gives one active invocation that no departure cancels, if it does. */
function invocationBreach({ model, before, candidate }: Situation, after: Configuration, invoked: JourneyOccurrence): string | undefined {
  const name = invocationName(invoked);
  const source = invokingSource(before, invoked);
  if (!source || !sameRetainedSource(source, after.journeys.get(source.id))) return `would leave or replace the retained source ${invoked.invokedFrom!.source} of ${name} without a departure from it`;
  if (!keepsRetainedScope(before, after, source)) return `would leave a CompositeState retained by ${name} without a departure from it`;
  const kept = after.journeys.get(invoked.id);
  if (completingExit(model, invoked, candidate) !== undefined) return kept && `would preserve ${name} although it takes a declared Transition to one of its own JourneyExits`;
  if (!kept) return `would end ${name} without a declared Transition to one of its own JourneyExits or a departure from it`;
  return sameInvocation(invoked, kept) ? undefined : `would alter ${name}`;
}

/**
 * Invocation integrity verification, run where a movement is applied, on what actually happened and independently of
 * the calculation. The movement and the Graph give each active invocation its outcome: its own Journey taking a declared
 * Transition to one of its JourneyExits completes it, and the invoked occurrence is gone while its retained source stays
 * exactly as suspended, inside the same CompositeStates; a departure from inside it cancels it, leaving that source's scope
 * too, and so on outwards; any other movement preserves both intact. `movement` is what was stated for the candidate: it
 * grounds a cancellation only if the Graph authorizes it, and nothing calculated from it is consulted. Returns `after`.
 */
export function verifyInvocations(situation: Situation, movement: Movement, after: Configuration): Configuration {
  const { before, candidate } = situation;
  const departure = departureOf(situation, movement);
  const preserved = [...before.journeys.values()].filter((item) => item.invokedFrom && !departure?.cancelled.includes(item));
  const breach = [
    departure && cancellationBreach(situation, after, departure),
    ...preserved.map((invoked) => invocationBreach(situation, after, invoked))
  ].find(Boolean);
  if (breach) unsupported(`${candidate.edge} at ${candidate.source} ${breach}`);
  return after;
}
