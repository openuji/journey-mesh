// OutgoingTransition: from a current State, navigate through a fixed JourneyEntry without implying a return. What the
// departure leaves, and whether this binding performs it, follow from the shared lifecycle and its restrictions.
import type { ModelEntryTransition } from "../../model/model.js";
import { entryCandidates, entryTransitionInstruction, type ExecutableMoveRule } from "../candidates.js";
import type { JourneyOccurrence } from "../configuration.js";

function unsupportedReason(source: JourneyOccurrence, edge: ModelEntryTransition): string | undefined {
  const at = `${edge.id} at ${source.id}`;
  if (edge.toEntry === undefined) return `${at}: OutgoingTransition with EntrySelector is not supported`;
  if (edge.command === undefined) return `${at}: an OutgoingTransition without a Command is not supported`;
  return undefined;
}

export const outgoingRule: ExecutableMoveRule = {
  rule: "entry-transition",
  executable: true,
  candidates: (model, configuration) => entryCandidates(model, configuration, "outgoing", "entry-transition", unsupportedReason),
  movement: (_model, _configuration, candidate) => ({
    kind: "depart", occurrence: candidate.source, ...(candidate.toEntry ? { entry: candidate.toEntry } : {})
  }),
  instruction: entryTransitionInstruction
};
