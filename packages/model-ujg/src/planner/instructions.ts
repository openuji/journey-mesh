// The execution instruction of a movement, with the occurrence and entry context it runs in.
import { unsupported } from "../errors.js";
import type { GraphCandidate } from "../graph/candidates.js";
import { journeyOccurrence, type Configuration, type OccurrenceId } from "../graph/configuration.js";
import type { Instruction } from "../instruction.js";
import type { UjgModel } from "../model/model.js";
import type { Id } from "../modules/core.js";
import { activeSourceStates, operabilityDirection } from "./support.js";

/** What a movement executes as, with the occurrence and entry context it runs in. */
export type MoveInstruction = Readonly<{ instruction: Instruction; occurrence: OccurrenceId; entry: Id }>;

function instructionOf(model: UjgModel, configuration: Configuration, { rule, edge, source, toEntry, child, direction }: GraphCandidate): Instruction {
  switch (rule) {
    case "transition":
      return { kind: "transition", transition: edge };
    case "adjacent":
      return { kind: "transition", transition: edge, direction: operabilityDirection[direction!], sourceStates: activeSourceStates(model.graph, configuration, source) };
    case "exit-continuation":
      return { kind: "control-flow", transition: edge, fromExit: journeyOccurrence(configuration, child!).vertex, ...(toEntry ? { toEntry } : {}) };
    case "state-collection":
      return unsupported(`${edge}: ${rule} movements have no execution instruction`);
    default:
      return { kind: "entry-transition", transition: edge, source: journeyOccurrence(configuration, source).vertex, toEntry: toEntry! };
  }
}

/** An exit continuation runs where its child exited; every other movement runs where it is offered. */
export function instructionFor(model: UjgModel, configuration: Configuration, candidate: GraphCandidate): MoveInstruction {
  const { id, entry } = journeyOccurrence(configuration, candidate.child ?? candidate.source);
  return { instruction: instructionOf(model, configuration, candidate), occurrence: id, entry };
}
