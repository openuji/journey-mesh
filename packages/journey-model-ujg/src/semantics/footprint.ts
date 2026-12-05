// The structural footprint of a candidate: which Journey occurrences it relies on and which it changes or removes,
// including a parent scope its exit would leave. It is topology only; it says nothing about domain effects.
import type { UjgModel } from "../model/model.js";
import type { Candidate } from "./candidates.js";
import { journeyOccurrence, nestedIn, type Configuration, type JourneyOccurrence, type OccurrenceId } from "./configuration.js";

export type Footprint = Readonly<{ reads: ReadonlySet<OccurrenceId>; writes: ReadonlySet<OccurrenceId> }>;

const subtree = (configuration: Configuration, occurrence: JourneyOccurrence) => [occurrence.id, ...nestedIn(configuration, occurrence.vertexOccurrence).journeys];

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

function movementWrites(model: UjgModel, configuration: Configuration, candidate: Candidate): OccurrenceId[] {
  const source = journeyOccurrence(configuration, candidate.source);
  const written = subtree(configuration, source);
  if (model.vertices.get(candidate.target ?? "")?.kind !== "exit") return written;
  const left = continuedScope(model, configuration, source, candidate.target!);
  return left ? subtree(configuration, left) : written;
}

export function footprint(model: UjgModel, configuration: Configuration, candidate: Candidate): Footprint {
  if (candidate.rule !== "composition") return { reads: new Set([candidate.source]), writes: new Set(movementWrites(model, configuration, candidate)) };
  const target = journeyOccurrence(configuration, candidate.targetJourney!);
  return { reads: new Set([candidate.source, target.id]), writes: new Set(target.vertex === candidate.target ? [target.id] : subtree(configuration, target)) };
}

const meets = (left: ReadonlySet<OccurrenceId>, right: ReadonlySet<OccurrenceId>) => [...left].some((id) => right.has(id));

/** Two movements conflict when one changes or removes what the other relies on or changes. */
export const conflicts = (left: Footprint, right: Footprint) =>
  meets(left.writes, right.reads) || meets(left.writes, right.writes) || meets(right.writes, left.reads);
