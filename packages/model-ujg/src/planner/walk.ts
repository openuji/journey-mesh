// What a movement did to the configuration, what a checkpoint expects to observe, and where a planned instruction sits.
// All are derived from configurations, never from raw edges: lowering does not reconstruct scopes.
import { journeyPath, type Configuration, type JourneyOccurrence, type OccurrenceId } from "../graph/configuration.js";
import { returnedInvocation, type InvocationReturn } from "../graph/invocation.js";
import type { ConcreteMember } from "../graph/concrete.js";
import type { Instruction } from "../instruction.js";
import type { UjgModel } from "../model/model.js";
import type { Id } from "../modules/core.js";
import type { Candidate } from "./kernel.js";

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

export function resolveMove(model: UjgModel, candidate: Candidate, before: Configuration, after: Configuration): ResolvedMove {
  const kept = (id: OccurrenceId) => before.journeys.get(id)?.vertexOccurrence === after.journeys.get(id)!.vertexOccurrence;
  const present = [...after.journeys.keys()];
  const returned = returnedInvocation(model.graph, candidate, before, after);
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
export type Observation = Readonly<{ occurrence: OccurrenceId; journey: Id; vertex: Id; vertexOccurrence: OccurrenceId; entry: Id; member?: ConcreteMember; continuity: "entered" | "retained" }>;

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
      occurrence: leaf.id, journey: leaf.journey, vertex: leaf.vertex, vertexOccurrence: leaf.vertexOccurrence, entry: leaf.entry, ...(leaf.member ? { member: leaf.member } : {}),
      continuity: previous?.journeys.get(leaf.id)?.vertexOccurrence === leaf.vertexOccurrence ? "retained" : "entered"
    }));
  return Object.freeze({ index, observations: Object.freeze(observations) });
}

/** An instruction with the occurrence and entry context it runs in, and the checkpoint it belongs to. */
export type PlannedInstruction = Readonly<{
  instruction: Instruction;
  occurrence: OccurrenceId;
  entry: Id;
  checkpoint?: number;
}>;

/** Where an instruction sits, for diagnostics: its occurrence and, for an observation, its checkpoint. */
export const whereOf = (item: PlannedInstruction) =>
  `occurrence ${item.occurrence}${item.checkpoint === undefined ? "" : `, checkpoint ${item.checkpoint}`}`;
