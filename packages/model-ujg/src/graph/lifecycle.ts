// The one calculation of an authorized movement against its configuration. Each primitive states what it reads, writes
// and departs by itself; one closure derives what departing leaves, including invocations the departure cancels.
// Application and footprints consume it and the binding's restrictions read it; nothing else reconstructs a scope.
import { assertArrivals, movementArrivals } from "./arrivals.js";
import { arrivalMembers } from "./concrete.js";
import { unsupported } from "../errors.js";
import {
  containment, invokingSource, journeyOccurrence, nestedIn,
  type Configuration, type JourneyOccurrence, type OccurrenceId
} from "./configuration.js";
import { continuationWrites, subtree } from "./footprint.js";
import { collectionOf } from "./model.js";
import type { Movement, Situation } from "./movement.js";
import { sameKey, sameMember, sameScope, scopeOf, type MemberKey } from "./position.js";
import { activateRoot, exitJourney, removeJourney, removeNested, replaceVertex, selectVertex } from "./scope.js";

type Change = (configuration: Configuration) => Configuration;

/**
 * A scope a departure leaves. Under the binding's current policy it is a whole root scope: a root Journey with everything
 * inside it, or every child of an unowned root CompositeState.
 */
export type DepartedScope = Readonly<{ root: JourneyOccurrence; journeys: readonly OccurrenceId[]; leave: Change }>;

export type Lifecycle = Readonly<{
  movement?: Movement;
  reads: ReadonlySet<OccurrenceId>;
  /** Journey occurrences the movement itself changes or removes, departed scopes included. */
  writes: ReadonlySet<OccurrenceId>;
  /** Journey occurrences that continuations of a reached JourneyExit would leave: a scheduling dependency, no departure. */
  scheduled: ReadonlySet<OccurrenceId>;
  departed: readonly DepartedScope[];
  /** Invoked occurrences the departure cancels, innermost first. */
  cancelled: readonly JourneyOccurrence[];
  /** The movement's own change once the departed scopes are left; absent when it cannot be performed. */
  change?: Change;
}>;

/** What a primitive does by itself, before anything follows from it. */
type Effect = Readonly<{
  reads: readonly OccurrenceId[];
  writes?: readonly OccurrenceId[];
  scheduled?: readonly OccurrenceId[];
  /** Occurrences whose root scope the movement leaves. */
  departs?: readonly JourneyOccurrence[];
  /** The invoked occurrence the movement completes: leaving it cancels nothing. */
  completes?: OccurrenceId;
  change?: Change;
}>;

const keep: Change = (configuration) => configuration;

type Primitive<K extends Movement["kind"]> = (situation: Situation, movement: Extract<Movement, { kind: K }>) => Effect;

const primitives: { [K in Movement["kind"]]: Primitive<K> } = {
  enter: ({ model, before, candidate }, { occurrence, vertex, selection, member }) => ({
    reads: [candidate.source],
    writes: subtree(before, journeyOccurrence(before, occurrence)),
    change: (configuration) => replaceVertex(model, configuration, occurrence, { vertex, selection, member })
  }),
  exit({ model, before, candidate }, { occurrence, exit }) {
    const exiting = journeyOccurrence(before, occurrence);
    const reached = { reads: [candidate.source], writes: subtree(before, exiting), scheduled: continuationWrites(model, before, exiting, exit) };
    // An invoked Journey completes by reaching its own exit: it leaves and its source resumes.
    if (exiting.invokedFrom) return { ...reached, departs: [exiting], completes: occurrence, change: keep };
    return { ...reached, change: (configuration) => exitJourney(configuration, occurrence, exit) };
  },
  select({ model, before, candidate }, { occurrence, vertex, entry }) {
    const target = journeyOccurrence(before, occurrence);
    return {
      reads: [candidate.source, occurrence],
      writes: target.vertex === vertex ? [occurrence] : subtree(before, target),
      change: (configuration) => selectVertex(model, configuration, occurrence, { vertex, entry })
    };
  },
  suspend({ model, before }, { occurrence, edge, entry }) {
    const source = journeyOccurrence(before, occurrence).vertexOccurrence;
    return { reads: [occurrence], writes: [occurrence], ...(entry === undefined ? {} : { change: (configuration: Configuration) => activateRoot(model, configuration, entry, undefined, Object.freeze({ edge, source })).configuration }) };
  },
  depart: ({ model, before }, { occurrence, entry }) => ({
    reads: [occurrence],
    departs: [journeyOccurrence(before, occurrence)],
    ...(entry === undefined ? {} : { change: (configuration: Configuration) => activateRoot(model, configuration, entry).configuration })
  })
};

const effectOf = <K extends Movement["kind"]>(situation: Situation, movement: Extract<Movement, { kind: K }>): Effect =>
  (primitives[movement.kind] as Primitive<K>)(situation, movement);

/** The root scope the binding leaves with an occurrence: its outermost containing Journey, or its unowned root CompositeState. */
function rootScope(configuration: Configuration, id: OccurrenceId): DepartedScope {
  const root = containment(configuration, id).at(-1)!;
  const scope = root.parentScope;
  return scope === undefined
    ? { root, journeys: subtree(configuration, root), leave: (target) => removeJourney(target, root.id) }
    : { root, journeys: nestedIn(configuration, scope).journeys, leave: (target) => removeNested(target, scope) };
}

/**
 * What departing leaves. Leaving the whole root scope is this binding's current policy. Graph itself requires that leaving an
 * invoked Journey without completing it cancels its invocation and leaves the retained source too, which can cancel
 * further invocations.
 */
function close(before: Configuration, { departs = [], completes }: Effect): Pick<Lifecycle, "departed" | "cancelled"> {
  const departed: DepartedScope[] = [];
  const cancelled: JourneyOccurrence[] = [];
  const queue = [...departs];
  for (let next = queue.shift(); next; next = queue.shift()) {
    const scope = rootScope(before, next.id);
    if (departed.some((item) => item.journeys.includes(scope.root.id))) continue;
    departed.push(scope);
    for (const invoked of scope.journeys.map((id) => journeyOccurrence(before, id))) {
      const source = invoked.id === completes ? undefined : invokingSource(before, invoked);
      if (!source) continue;
      cancelled.push(invoked);
      queue.push(source);
    }
  }
  return { departed, cancelled };
}

/** What an authorized movement does to its configuration; without one, the candidate only reads its source. */
export function calculate(situation: Situation, movement: Movement | undefined): Lifecycle {
  const effect: Effect = movement ? effectOf(situation, movement) : { reads: [situation.candidate.source] };
  const { departed, cancelled } = close(situation.before, effect);
  return {
    ...(movement ? { movement } : {}),
    reads: new Set(effect.reads),
    writes: new Set([...(effect.writes ?? []), ...departed.flatMap((scope) => scope.journeys)]),
    scheduled: new Set(effect.scheduled),
    departed,
    cancelled,
    ...(effect.change ? { change: effect.change } : {})
  };
}

/** The after-configuration: the departed scopes leave, then the movement's own change applies. */
function applyLifecycle(before: Configuration, { departed, change }: Lifecycle): Configuration {
  if (!change) throw new Error("Missing executable movement intent");
  return change(departed.reduce((configuration, scope) => scope.leave(configuration), before));
}

/** Each result of one authorized lifecycle. Scopes are activated once, and not until a move or its entry choices need it. */
export function outcomes({ model, before, candidate, structure }: Situation, lifecycle: Lifecycle) {
  let after: Configuration | undefined;
  const apply = () => after ??= applyLifecycle(before, lifecycle);
  if (candidate.limit || !structure?.arrivals?.length) return [{ candidate, apply }];
  const movement = lifecycle.movement;
  const selected = movement?.kind === "select" ? movement.occurrence : undefined;
  return movementArrivals(model, structure, before, apply(), selected).map(({ after, arrivals, limit }) => ({
    candidate: { ...candidate, ...(arrivals.length ? { arrivals } : {}), ...(limit === undefined ? {} : { limit }) }, apply: () => after
  }));
}

/** The members a fresh stay may be at: what its movement enters, else what its arrival allows and the candidate chose there. */
function authorizedMembers({ model, before, candidate, structure }: Situation, movement: Movement, after: Configuration, stay: JourneyOccurrence): readonly (MemberKey | undefined)[] {
  if (movement.kind === "enter" && movement.occurrence === stay.id) return [movement.member];
  const expected = collectionOf(model, stay.vertex) && arrivalMembers(structure, stay.entry, scopeOf(after, stay));
  if (!expected) return [undefined];
  return expected.length === 1 ? expected : expected.filter((member) => candidate.arrivals?.some((chosen) => sameMember(chosen, member)));
}

/**
 * Independent concrete postconditions of the ordinary lifecycle, read off every stay of the result: a retained stay keeps
 * its member and scope, and a fresh one is at a member authorized for it. Nothing the calculation found is consulted.
 */
export function verifyLifecycle(situation: Situation, movement: Movement, after: Configuration): Configuration {
  const { before, candidate } = situation;
  for (const stay of after.journeys.values()) {
    const previous = before.journeys.get(stay.id);
    if (previous?.vertexOccurrence === stay.vertexOccurrence) {
      if (!sameKey(previous.member, stay.member) || !sameScope(scopeOf(before, previous), scopeOf(after, stay))) unsupported(`${candidate.edge}: retained stay ${stay.vertexOccurrence} changed its concrete member or scope`);
    } else if (!authorizedMembers(situation, movement, after, stay).some((member) => sameKey(member, stay.member))) {
      unsupported(`${candidate.edge}: fresh stay ${stay.vertexOccurrence} at ${stay.vertex} did not establish its authorized concrete member`);
    }
  }
  assertArrivals(before, after, candidate.arrivals ?? []);
  return after;
}
