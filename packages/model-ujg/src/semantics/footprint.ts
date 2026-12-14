// Structural footprint primitives: which Journey occurrences a movement relies on and directly changes or removes,
// plus downstream scope closure through triggered parent exit continuations. Topology only; says nothing about effects.
import type { UjgModel } from "../model/model.js";
import type { Id } from "../modules/core.js";
import { exitContinuations } from "./candidates.js";
import { journeyOccurrence, nestedIn, type Configuration, type JourneyOccurrence, type OccurrenceId } from "./configuration.js";

export type Footprint = Readonly<{ reads: ReadonlySet<OccurrenceId>; writes: ReadonlySet<OccurrenceId> }>;

/** `occurrence` and every Journey occurrence nested inside its current vertex. */
export const subtree = (configuration: Configuration, occurrence: JourneyOccurrence): OccurrenceId[] =>
  [occurrence.id, ...nestedIn(configuration, occurrence.vertexOccurrence).journeys];

/** Direct footprint for a movement that replaces or exits its own source Journey's current vertex. */
export const localFootprint = (_model: UjgModel, configuration: Configuration, candidate: Readonly<{ source: OccurrenceId }>): Footprint => ({
  reads: new Set([candidate.source]),
  writes: new Set(subtree(configuration, journeyOccurrence(configuration, candidate.source)))
});

/** Outermost Journey occurrence an exit could leave via conservative transitive closure over all matching continuations. */
function continuedScope(model: UjgModel, configuration: Configuration, exited: JourneyOccurrence, exit: Id): JourneyOccurrence | undefined {
  let outermost: JourneyOccurrence | undefined;
  let maxHops = 0;
  const visited = new Set<string>();
  const queue: Array<readonly [JourneyOccurrence, Id, number]> = [[exited, exit, 0]];
  while (queue.length) {
    const [child, reached, hops] = queue.shift()!;
    const key = `${child.id}\u0000${reached}`;
    if (visited.has(key) || child.parentScope === undefined) continue;
    visited.add(key);
    const scope = configuration.composites.get(child.parentScope)!;
    if (scope.parentJourney === undefined) continue;
    const parent = journeyOccurrence(configuration, scope.parentJourney);
    const matches = exitContinuations(model, parent.journey, scope.composite, reached);
    if (!matches.length) continue;
    if (hops + 1 > maxHops) { maxHops = hops + 1; outermost = parent; }
    for (const edge of matches) {
      if (model.graph.vertices.get(edge.to)?.kind === "exit") queue.push([parent, edge.to, hops + 1]);
    }
  }
  return outermost;
}

/** The Journey occurrences the continuations a reached JourneyExit triggers would leave: a scheduling dependency. */
export function continuationWrites(model: UjgModel, configuration: Configuration, exited: JourneyOccurrence, exit: Id): readonly OccurrenceId[] {
  const left = continuedScope(model, configuration, exited, exit);
  return left ? subtree(configuration, left) : [];
}

/** Extends a direct footprint with any parent scope a reached JourneyExit would leave via continuations. */
export function withExitContinuations(
  model: UjgModel,
  configuration: Configuration,
  candidate: Readonly<{ source: OccurrenceId; target?: Id }>,
  direct: Footprint
): Footprint {
  if (model.graph.vertices.get(candidate.target ?? "")?.kind !== "exit") return direct;
  const scheduled = continuationWrites(model, configuration, journeyOccurrence(configuration, candidate.source), candidate.target!);
  return scheduled.length ? { reads: direct.reads, writes: new Set([...direct.writes, ...scheduled]) } : direct;
}

const meets = (left: ReadonlySet<OccurrenceId>, right: ReadonlySet<OccurrenceId>) => [...left].some((id) => right.has(id));

/** Two movements conflict when one changes or removes what the other relies on or changes. */
export const conflicts = (left: Footprint, right: Footprint) =>
  meets(left.writes, right.reads) || meets(left.writes, right.writes) || meets(right.writes, left.reads);
