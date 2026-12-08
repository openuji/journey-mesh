// Structural footprint primitives: which Journey occurrences a movement relies on and directly changes or removes,
// plus downstream scope closure through triggered parent exit continuations. Topology only; says nothing about effects.
import type { Id, UjgModel } from "../model/model.js";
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

/** The outermost Journey occurrence an exit would leave through required parent continuations, if any. */
function continuedScope(model: UjgModel, configuration: Configuration, exited: JourneyOccurrence, exit: string): JourneyOccurrence | undefined {
  let left: JourneyOccurrence | undefined;
  for (let child = exited, reached = exit; child.parentScope !== undefined; ) {
    const scope = configuration.composites.get(child.parentScope)!;
    if (scope.parentJourney === undefined) break;
    const parent = journeyOccurrence(configuration, scope.parentJourney);
    const continuation = model.journeys.get(parent.journey)!.transitions.map((id) => model.transitions.get(id)!)
      .find((edge) => edge.kind === "transition" && edge.from === scope.composite && edge.fromExit === reached);
    if (!continuation) break;
    left = parent;
    if (model.vertices.get(continuation.to)?.kind !== "exit") break;
    child = parent;
    reached = continuation.to;
  }
  return left;
}

/** Extends a rule's direct footprint with any parent scope a reached JourneyExit would leave via continuations. */
export function withExitContinuations(
  model: UjgModel,
  configuration: Configuration,
  candidate: Readonly<{ source: OccurrenceId; target?: Id }>,
  direct: Footprint
): Footprint {
  if (model.vertices.get(candidate.target ?? "")?.kind !== "exit") return direct;
  const source = journeyOccurrence(configuration, candidate.source);
  const left = continuedScope(model, configuration, source, candidate.target!);
  return left ? { reads: direct.reads, writes: new Set([...direct.writes, ...subtree(configuration, left)]) } : direct;
}

const meets = (left: ReadonlySet<OccurrenceId>, right: ReadonlySet<OccurrenceId>) => [...left].some((id) => right.has(id));

/** Two movements conflict when one changes or removes what the other relies on or changes. */
export const conflicts = (left: Footprint, right: Footprint) =>
  meets(left.writes, right.reads) || meets(left.writes, right.writes) || meets(right.writes, left.reads);
