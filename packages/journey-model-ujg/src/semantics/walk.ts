// What a movement did to the configuration, and what a checkpoint expects to observe. Both are derived from
// configurations, never from raw edges: lowering does not reconstruct scopes.
import type { Id, UjgModel } from "../model/model.js";
import type { Candidate } from "./candidates.js";
import { journeyPath, type Configuration, type JourneyOccurrence, type OccurrenceId } from "./configuration.js";

/** Recorded when a movement exits an invoked Journey and returns to its suspended source stay. */
export type InvocationReturn = Readonly<{ edge: Id; source: OccurrenceId; exit: Id }>;

export type ResolvedMove = Readonly<{
  candidate: Candidate;
  before: Configuration;
  after: Configuration;
  /** Journey occurrences the movement removed with their scopes. */
  removed: readonly OccurrenceId[];
  /** Journey occurrences that entered a vertex: new occurrences and replaced vertices. */
  entered: readonly OccurrenceId[];
  /** Journey occurrences that kept their vertex occurrence. */
  retained: readonly OccurrenceId[];
  /** Present when this movement returned from an invocation to its suspended source. */
  invocationReturn?: InvocationReturn;
}>;

/** The exit `edge` reaches when it is a declared local Transition of `occurrence`'s Journey from its current vertex to one of that Journey's exits. */
function declaredExit(model: UjgModel, occurrence: JourneyOccurrence, edge: Id): Id | undefined {
  const journey = model.journeys.get(occurrence.journey)!;
  const transition = journey.transitions.includes(edge) ? model.transitions.get(edge) : undefined;
  if (transition?.kind !== "transition" || transition.from !== occurrence.vertex) return undefined;
  return journey.exits.includes(transition.to) ? transition.to : undefined;
}

/**
 * The invocation `candidate` legitimately completed: its own invoked occurrence took a declared local Transition from
 * its current vertex to one of its Journey's exits, and the source stay remains.
 */
export function returnedInvocation(model: UjgModel, candidate: Candidate, before: Configuration, after: Configuration): InvocationReturn | undefined {
  const source = before.journeys.get(candidate.source);
  if (!source?.invokedFrom || after.journeys.has(source.id)) return undefined;
  const exit = declaredExit(model, source, candidate.edge);
  if (exit === undefined || exit !== candidate.target) return undefined;
  if (![...after.journeys.values()].some((item) => item.vertexOccurrence === source.invokedFrom!.source)) return undefined;
  return Object.freeze({ edge: source.invokedFrom.edge, source: source.invokedFrom.source, exit });
}

export function resolveMove(model: UjgModel, candidate: Candidate, before: Configuration, after: Configuration): ResolvedMove {
  const kept = (id: OccurrenceId) => before.journeys.get(id)?.vertexOccurrence === after.journeys.get(id)!.vertexOccurrence;
  const present = [...after.journeys.keys()];
  const returned = returnedInvocation(model, candidate, before, after);
  return Object.freeze({
    candidate, before, after,
    removed: [...before.journeys.keys()].filter((id) => !after.journeys.has(id)),
    entered: present.filter((id) => !kept(id)),
    retained: present.filter(kept),
    ...(returned ? { invocationReturn: returned } : {})
  });
}

/**
 * A current leaf State expected at a checkpoint. `retained` claims the same stay as at the previous checkpoint, which
 * an observation of presence alone does not establish.
 */
export type Observation = Readonly<{ occurrence: OccurrenceId; journey: Id; vertex: Id; vertexOccurrence: OccurrenceId; entry: Id; continuity: "entered" | "retained" }>;

export type Checkpoint = Readonly<{ index: number; observations: readonly Observation[] }>;

/** Every observable leaf of the configuration, by Journey path, compared with the previous checkpoint. */
export function checkpoint(
  configuration: Configuration,
  index: number,
  leaves: readonly JourneyOccurrence[],
  previous?: Configuration
): Checkpoint {
  const observations = leaves
    .map((leaf) => ({ leaf, path: journeyPath(configuration, leaf.id) }))
    .sort((left, right) => left.path.localeCompare(right.path))
    .map(({ leaf }): Observation => ({
      occurrence: leaf.id, journey: leaf.journey, vertex: leaf.vertex, vertexOccurrence: leaf.vertexOccurrence, entry: leaf.entry,
      continuity: previous?.journeys.get(leaf.id)?.vertexOccurrence === leaf.vertexOccurrence ? "retained" : "entered"
    }));
  return Object.freeze({ index, observations: Object.freeze(observations) });
}
