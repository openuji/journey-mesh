// The execution instruction of a movement, with the occurrence and entry context it runs in. Its endpoints are those of
// the Graph candidate and the occurrence it leaves; no declaration is read again.
import type { GraphCandidate } from "../graph/candidates.js";
import { journeyOccurrence, nestedIn, type Configuration, type OccurrenceId } from "../graph/configuration.js";
import type { GraphModel } from "../graph/model.js";
import type { Instruction } from "../instruction.js";
import type { Id } from "../modules/core.js";
import type { MaterializationQuery } from "../modules/operability.js";

/** What a movement executes as, with the occurrence and entry context it runs in. */
export type MoveInstruction = Readonly<{ instruction: Instruction; occurrence: OccurrenceId; entry: Id }>;

/** The State an occurrence is at, or the active States nested in its CompositeState. */
function activeSourceStates(model: GraphModel, configuration: Configuration, id: OccurrenceId): readonly Id[] {
  const occurrence = journeyOccurrence(configuration, id);
  const within = [occurrence, ...nestedIn(configuration, occurrence.vertexOccurrence).journeys.map((nested) => journeyOccurrence(configuration, nested))];
  const states = within.filter((item) => item.status === "active" && model.vertices.get(item.vertex)?.kind === "state").map((item) => item.vertex);
  return [...new Set(states)].sort();
}

/** Where the input of a movement can start, and the direction it crosses in. */
export const inputContext = (model: GraphModel, configuration: Configuration, { source, direction }: GraphCandidate): MaterializationQuery =>
  ({ ...(direction ? { direction } : {}), sourceStates: activeSourceStates(model, configuration, source) });

/** An exit continuation runs where its child exited; every other movement runs where it is offered. */
export function instructionFor(model: GraphModel, configuration: Configuration, candidate: GraphCandidate): MoveInstruction {
  const { edge, source, target, toEntry, child } = candidate;
  const taken = { transition: edge, from: journeyOccurrence(configuration, source).vertex, to: target!,
    ...(candidate.sourceMember || candidate.targetMember || candidate.established !== undefined || candidate.arrivals ? { concrete: {
      sourceStay: candidate.sourceVertex, source: candidate.sourceMember, destination: candidate.targetMember, selectedEntry: candidate.toEntry, arrivals: candidate.arrivals
    } } : {})
  };
  const { id, entry, vertex } = journeyOccurrence(configuration, child ?? source);
  const instruction: Instruction = child === undefined
    ? { kind: "transition", ...taken, ...inputContext(model, configuration, candidate) }
    : { kind: "control-flow", ...taken, fromExit: vertex, ...(toEntry ? { toEntry } : {}) };
  return { instruction, occurrence: id, entry };
}
