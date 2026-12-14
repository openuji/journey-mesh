// Ordinary Transitions from current vertices, and the local movement they, adjacencies and exit continuations state.
import type { UjgModel } from "../../model/model.js";
import { edgeFields, sourceFields, type Candidate, type MoveRule } from "../candidates.js";
import { activeJourneys, journeyOccurrence, type Configuration } from "../configuration.js";
import { selectionOf, type Movement } from "../movement.js";

function support(candidate: Omit<Candidate, "supported" | "reason">): Candidate {
  if (candidate.command === undefined) return { ...candidate, supported: false, reason: "a movement without a Command needs an execution instruction that does not exist yet" };
  return { ...candidate, supported: true };
}

/** Moving within the offering Journey: reaching its exit, or entering another vertex with the child entry selected. */
export function localMovement(model: UjgModel, _configuration: Configuration, candidate: Candidate): Movement {
  const target = model.graph.vertices.get(candidate.target!)!;
  if (target.kind === "exit") return { kind: "exit", occurrence: candidate.source, exit: target.id };
  return { kind: "enter", occurrence: candidate.source, vertex: target.id, selection: selectionOf(model, candidate.toEntry) };
}

export const transitionRule: MoveRule = {
  rule: "transition",
  executable: true,
  candidates(model, configuration) {
    return activeJourneys(configuration).flatMap((occurrence) => model.graph.journeys.get(occurrence.journey)!.transitions
      .map((edge) => model.graph.transitions.get(edge)!)
      .filter((transition) => transition.kind === "transition" && transition.from === occurrence.vertex && transition.fromExit === undefined)
      .map((transition) => support({
        rule: "transition", ...sourceFields(occurrence), target: transition.to, ...edgeFields(model, transition), required: false
      })));
  },
  movement: localMovement,
  instruction(_model, configuration, candidate) {
    const source = journeyOccurrence(configuration, candidate.source);
    return { instruction: { kind: "transition", transition: candidate.edge }, occurrence: source.id, entry: source.entry };
  }
};
