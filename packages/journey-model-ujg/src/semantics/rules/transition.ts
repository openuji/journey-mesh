// Ordinary Transitions from current vertices, and the movement both they and exit continuations perform.
import type { UjgModel } from "../../model/model.js";
import { conditionSetsOf, type Candidate, type MoveRule } from "../candidates.js";
import { journeyOccurrence, type Configuration } from "../configuration.js";
import { localFootprint } from "../footprint.js";
import { completeExit, replaceVertex } from "../scope.js";

function support(candidate: Omit<Candidate, "supported" | "reason">): Candidate {
  if (candidate.guard !== undefined) return { ...candidate, supported: false, reason: "guarded movement selection needs Condition resolution" };
  if (candidate.command === undefined) return { ...candidate, supported: false, reason: "a movement without a Command needs an execution instruction that does not exist yet" };
  return { ...candidate, supported: true };
}

/** Enters the candidate's target: an exit completes its Journey occurrence; a vertex replaces the current one. */
export function enterTarget(model: UjgModel, configuration: Configuration, candidate: Candidate): Configuration {
  const target = model.vertices.get(candidate.target!)!;
  if (target.kind === "exit") return completeExit(configuration, candidate.source, target.id);
  const owner = candidate.toEntry === undefined ? undefined : model.entries.get(candidate.toEntry)?.journey;
  return replaceVertex(model, configuration, candidate.source, { vertex: target.id, ...(owner ? { selection: new Map([[owner, candidate.toEntry!]]) } : {}) });
}

export const transitionRule: MoveRule = {
  rule: "transition",
  executable: true,
  candidates(model, configuration) {
    const result: Candidate[] = [];
    for (const occurrence of configuration.journeys.values()) {
      if (occurrence.status !== "active") continue;
      for (const edge of model.journeys.get(occurrence.journey)!.transitions) {
        const transition = model.transitions.get(edge)!;
        if (transition.kind !== "transition" || transition.from !== occurrence.vertex || transition.fromExit !== undefined) continue;
        result.push(support({
          rule: "transition", edge, source: occurrence.id, sourceVertex: occurrence.vertexOccurrence, target: transition.to,
          ...(transition.toEntry ? { toEntry: transition.toEntry } : {}), ...(transition.command ? { command: transition.command } : {}),
          ...(transition.condition ? { guard: transition.condition } : {}), conditionSets: conditionSetsOf(model, edge), required: false
        }));
      }
    }
    return result;
  },
  footprint: localFootprint,
  apply: (model, configuration, candidate) => {
    journeyOccurrence(configuration, candidate.source);
    return enterTarget(model, configuration, candidate);
  },
  instruction(_model, configuration, candidate) {
    const source = journeyOccurrence(configuration, candidate.source);
    return { instruction: { kind: "transition", transition: candidate.edge }, occurrence: source.id, entry: source.entry };
  }
};
