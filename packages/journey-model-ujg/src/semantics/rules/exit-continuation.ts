// A parent Transition `from` a current CompositeState with `fromExit` naming the exit a child has reached. It must be
// taken before any other movement: it leaves the CompositeState and so ends every sibling with it.
import { edgeFields, exitContinuations, sourceFields, type Candidate, type MoveRule } from "../candidates.js";
import { journeyOccurrence } from "../configuration.js";
import { localFootprint } from "../footprint.js";
import { enterTarget } from "./transition.js";

function support(candidate: Omit<Candidate, "supported" | "reason">): Candidate {
  if (candidate.command !== undefined) return { ...candidate, supported: false, reason: "an exit continuation with a Command is not supported" };
  return { ...candidate, supported: true };
}

export const exitContinuationRule: MoveRule = {
  rule: "exit-continuation",
  executable: true,
  candidates(model, configuration) {
    const result: Candidate[] = [];
    for (const composite of configuration.composites.values()) {
      if (composite.parentJourney === undefined) continue;
      const parent = configuration.journeys.get(composite.parentJourney)!;
      for (const childId of composite.children) {
        const child = configuration.journeys.get(childId)!;
        if (child.status !== "exited") continue;
        // The parent offers it from its current vertex stay, which is this CompositeState occurrence.
        for (const transition of exitContinuations(model, parent.journey, composite.composite, child.vertex)) {
          result.push(support({
            rule: "exit-continuation", ...sourceFields(parent), child: childId, target: transition.to, ...edgeFields(model, transition), required: true
          }));
        }
      }
    }
    return result;
  },
  footprint: localFootprint,
  apply: enterTarget,
  instruction(_model, configuration, candidate) {
    const child = journeyOccurrence(configuration, candidate.child!);
    return {
      instruction: { kind: "control-flow", transition: candidate.edge, fromExit: child.vertex, ...(candidate.toEntry ? { toEntry: candidate.toEntry } : {}) },
      occurrence: child.id,
      entry: child.entry
    };
  }
};
