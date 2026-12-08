// A parent Transition `from` a current CompositeState with `fromExit` naming the exit a child has reached. It must be
// taken before any other movement: it leaves the CompositeState and so ends every sibling with it.
import { conditionSetsOf, type Candidate, type MoveRule } from "../candidates.js";
import { journeyOccurrence } from "../configuration.js";
import { localFootprint } from "../footprint.js";
import { enterTarget } from "./transition.js";

function support(candidate: Omit<Candidate, "supported" | "reason">): Candidate {
  if (candidate.guard !== undefined) return { ...candidate, supported: false, reason: "guarded exit continuation needs Condition resolution" };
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
        for (const edge of model.journeys.get(parent.journey)!.transitions) {
          const transition = model.transitions.get(edge)!;
          if (transition.kind !== "transition" || transition.from !== composite.composite || transition.fromExit !== child.vertex) continue;
          result.push(support({
            rule: "exit-continuation", edge, source: parent.id, sourceVertex: composite.id, child: childId, target: transition.to,
            ...(transition.toEntry ? { toEntry: transition.toEntry } : {}), ...(transition.command ? { command: transition.command } : {}),
            ...(transition.condition ? { guard: transition.condition } : {}), conditionSets: conditionSetsOf(model, edge), required: true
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
