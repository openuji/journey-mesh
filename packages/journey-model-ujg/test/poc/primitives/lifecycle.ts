// The one authoritative calculation of a selected movement. Each semantic primitive states what it reads, writes,
// schedules and departs by itself; one shared closure derives the outcome of every active invocation, including
// cancellation by departure, which leaves the retained source scope. Application, footprint, evidence and the D10
// check all read the calculation; no consumer reconstructs a scope.
import type { Id } from "../../../src/model/model.js";
import { journeyOccurrence, nestedIn, withJourney, type Configuration, type JourneyOccurrence, type OccurrenceId } from "../../../src/semantics/configuration.js";
import { subtree, withExitContinuations } from "../../../src/semantics/footprint.js";
import { activateRoot, exitJourney, removeJourney, removeNested, replaceVertex, selectVertex } from "../../../src/semantics/scope.js";
import type { InvocationReturn } from "../../../src/semantics/walk.js";
import type { Movement, World } from "./movement.js";

/** How one active invocation ends (tmp/stage9a.md §7); `sourceLeft` is source-side cancellation, which the binding refuses. */
export type InvocationOutcome =
  | Readonly<{ kind: "preserved" }>
  | Readonly<{ kind: "completed"; invocationReturn: InvocationReturn }>
  | Readonly<{ kind: "cancelled" }>
  | Readonly<{ kind: "sourceLeft"; source: OccurrenceId }>;

/** What a primitive does by itself: its own reads and writes, the occurrences it departs, and its own change. */
type Effect = Readonly<{
  reads: readonly OccurrenceId[];
  writes: readonly OccurrenceId[];
  departs: readonly JourneyOccurrence[];
  /** The invoked occurrence the movement completes, and the own JourneyExit it reaches. */
  completes?: Readonly<{ occurrence: OccurrenceId; exit: Id }>;
  scheduled: readonly OccurrenceId[];
  enter(configuration: Configuration): Configuration;
}>;

export type Calculation = Readonly<{
  movement?: Movement;
  reads: ReadonlySet<OccurrenceId>;
  writes: ReadonlySet<OccurrenceId>;
  /** Journey occurrences that exit continuations a reached JourneyExit triggers would leave: a scheduling dependency. */
  scheduled: ReadonlySet<OccurrenceId>;
  /** Root scopes left whole, those of cancelled invocations' retained sources included. */
  departed: readonly JourneyOccurrence[];
  invocations: ReadonlyMap<OccurrenceId, InvocationOutcome>;
  enter(configuration: Configuration): Configuration;
}>;

/** The binding's Stage 9 departure policy: the outermost structural ancestor of an occurrence, whose root scope is left. */
function structuralRoot(configuration: Configuration, id: OccurrenceId): JourneyOccurrence {
  let current = journeyOccurrence(configuration, id);
  for (let parent = current.parentScope && configuration.composites.get(current.parentScope)?.parentJourney; parent; ) {
    current = journeyOccurrence(configuration, parent);
    parent = current.parentScope && configuration.composites.get(current.parentScope)?.parentJourney;
  }
  return current;
}

/** A departed root's scope: a root Journey with everything inside it, or every child of an unowned root CompositeState. */
export const rootScope = (configuration: Configuration, root: JourneyOccurrence) => root.parentScope === undefined
  ? { journeys: subtree(configuration, root), remove: (target: Configuration) => removeJourney(target, root.id) }
  : { journeys: nestedIn(configuration, root.parentScope).journeys, remove: (target: Configuration) => removeNested(target, root.parentScope!) };

const enterRoot = (world: World, configuration: Configuration, entry: Id, edge?: Id): Configuration => {
  const { configuration: activated, occurrence } = activateRoot(world.model, configuration, entry);
  if (edge === undefined) return activated;
  const source = journeyOccurrence(world.before, world.candidate.source).vertexOccurrence;
  return withJourney(activated, { ...journeyOccurrence(activated, occurrence), invokedFrom: Object.freeze({ edge, source }) });
};

const still = (configuration: Configuration) => configuration;

/** The semantic primitives: each movement kind's own effect, with nothing derived from other occurrences. */
const primitives: { [K in Movement["kind"]]: (world: World, movement: Extract<Movement, { kind: K }>) => Effect } = {
  enter: ({ model, before, candidate }, { occurrence, vertex, selection }) => ({
    reads: [candidate.source], writes: subtree(before, journeyOccurrence(before, occurrence)), departs: [], scheduled: [],
    enter: (configuration) => replaceVertex(model, configuration, occurrence, { vertex, ...(selection ? { selection } : {}) })
  }),
  exit: ({ model, before, candidate }, { occurrence, exit }) => {
    const journey = journeyOccurrence(before, occurrence);
    const reached = { reads: [candidate.source], writes: subtree(before, journey), scheduled: [...withExitContinuations(model, before, { source: occurrence, target: exit }, { reads: new Set(), writes: new Set() }).writes] };
    return journey.invokedFrom
      ? { ...reached, departs: [journey], completes: { occurrence, exit }, enter: still }
      : { ...reached, departs: [], enter: (configuration) => exitJourney(configuration, occurrence, exit) };
  },
  select: ({ model, before, candidate }, { occurrence, vertex, entry }) => {
    const target = journeyOccurrence(before, occurrence);
    return {
      reads: [candidate.source, occurrence], writes: target.vertex === vertex ? [occurrence] : subtree(before, target), departs: [], scheduled: [],
      enter: (configuration) => selectVertex(model, configuration, occurrence, { vertex, entry })
    };
  },
  suspend: (world, { occurrence, edge, entry }) => ({
    reads: [occurrence], writes: [occurrence], departs: [], scheduled: [], enter: (configuration) => enterRoot(world, configuration, entry!, edge)
  }),
  depart: (world, { occurrence, entry }) => ({
    reads: [occurrence], writes: [], departs: [journeyOccurrence(world.before, occurrence)], scheduled: [], enter: (configuration) => enterRoot(world, configuration, entry!)
  })
};

const effectOf = <K extends Movement["kind"]>(world: World, movement: Extract<Movement, { kind: K }>): Effect =>
  (primitives[movement.kind] as (world: World, movement: Extract<Movement, { kind: K }>) => Effect)(world, movement);

type Invoked = JourneyOccurrence & Readonly<{ invokedFrom: NonNullable<JourneyOccurrence["invokedFrom"]> }>;
export const invocations = (configuration: Configuration): readonly Invoked[] =>
  [...configuration.journeys.values()].filter((item): item is Invoked => item.invokedFrom !== undefined);
export const sourceOf = (configuration: Configuration, invoked: Invoked) =>
  [...configuration.journeys.values()].find((item) => item.vertexOccurrence === invoked.invokedFrom.source)!;

/**
 * The shared closure. A departed occurrence leaves its root scope (the binding's Stage 9 policy). An invoked root
 * departed without its own completion is cancelled, and cancellation departs the retained source (spec 359–363), which
 * can cancel further invocations. An invocation whose source is written while it stays is source-side cancellation
 * (spec 367), recorded but not performed.
 */
function close(world: World, effect: Effect): Pick<Calculation, "departed" | "invocations" | "writes"> {
  const { before } = world;
  const departed: JourneyOccurrence[] = [];
  const left = new Set<OccurrenceId>();
  const cancelled = new Set<OccurrenceId>();
  for (const queue = [...effect.departs]; queue.length; ) {
    const root = structuralRoot(before, queue.shift()!.id);
    if (departed.some((item) => item.id === root.id)) continue;
    departed.push(root);
    for (const id of rootScope(before, root).journeys) left.add(id);
    for (const invoked of invocations(before).filter((item) => left.has(item.id) && item.id !== effect.completes?.occurrence && !cancelled.has(item.id))) {
      cancelled.add(invoked.id);
      queue.push(sourceOf(before, invoked));
    }
  }
  const writes = new Set([...effect.writes, ...left]);
  const outcome = (invoked: Invoked): InvocationOutcome => {
    const { edge, source: vertex } = invoked.invokedFrom;
    if (invoked.id === effect.completes?.occurrence) return { kind: "completed", invocationReturn: { edge, source: vertex, exit: effect.completes.exit } };
    if (cancelled.has(invoked.id)) return { kind: "cancelled" };
    const source = sourceOf(before, invoked).id;
    return writes.has(source) ? { kind: "sourceLeft", source } : { kind: "preserved" };
  };
  return { departed, writes, invocations: new Map(invocations(before).map((invoked) => [invoked.id, outcome(invoked)])) };
}

/** The calculation of a movement in the before-configuration; with no movement, the candidate only reads its source. */
export function calculate(world: World, movement: Movement | undefined): Calculation {
  const effect: Effect = movement ? effectOf(world, movement) : { reads: [world.candidate.source], writes: [], departs: [], scheduled: [], enter: still };
  return { ...(movement ? { movement } : {}), reads: new Set(effect.reads), scheduled: new Set(effect.scheduled), enter: effect.enter, ...close(world, effect) };
}

/** The after-configuration: the departed scopes leave, then the movement's own change applies on the existing allocator. */
export const applyCalculation = (before: Configuration, calculation: Calculation): Configuration =>
  calculation.enter(calculation.departed.reduce((configuration, root) => rootScope(before, root).remove(configuration), before));
