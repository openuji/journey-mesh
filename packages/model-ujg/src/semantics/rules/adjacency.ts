// AdjacentTransition: bidirectional crossing across a shared border between neighboring local vertices of the same
// Journey. Supported in a crossing direction when at least one applicable TransitionMaterialization is declared for it.
import { matchingMaterializations, type Id, type UjgModel } from "../../model/model.js";
import { sourceFields, type Candidate, type ExecutableMoveRule } from "../candidates.js";
import { activeJourneys, journeyOccurrence, nestedIn, type Configuration, type JourneyOccurrence } from "../configuration.js";
import { localFootprint } from "../footprint.js";
import { enterTarget } from "./transition.js";

const operabilityDirection = { forward: "operability:forward", backward: "operability:backward" } as const;

/** Active nested leaf States of a CompositeState occurrence (excluding exited/non-State occurrences), or the State itself. */
function activeSourceStates(model: UjgModel, configuration: Configuration, occurrence: JourneyOccurrence): readonly Id[] {
  const vertex = model.vertices.get(occurrence.vertex);
  if (vertex?.kind === "state") return [occurrence.vertex];
  if (vertex?.kind !== "composite") return [];
  const states = nestedIn(configuration, occurrence.vertexOccurrence).journeys
    .map((id) => journeyOccurrence(configuration, id))
    .filter((child) => child.status === "active" && model.vertices.get(child.vertex)?.kind === "state")
    .map((child) => child.vertex);
  return [...new Set(states)].sort();
}

function crossingCandidate(
  model: UjgModel,
  occurrence: JourneyOccurrence,
  sourceStates: readonly Id[],
  edge: Id,
  direction: "forward" | "backward",
  target: Id
): Candidate {
  const opDirection = operabilityDirection[direction];
  const supported = matchingMaterializations(model, edge, { direction: opDirection, sourceStates }).length > 0;
  return {
    rule: "adjacent", edge, ...sourceFields(occurrence), direction, target, conditionSets: [], required: false, supported,
    ...(supported ? {} : { reason: `AdjacentTransition ${edge} (${opDirection}) has no applicable TransitionMaterialization` })
  };
}

export const adjacencyRule: ExecutableMoveRule = {
  rule: "adjacent",
  executable: true,
  candidates(model, configuration) {
    return activeJourneys(configuration).flatMap((occurrence) => {
      const sourceStates = activeSourceStates(model, configuration, occurrence);
      return model.journeys.get(occurrence.journey)!.transitions.flatMap((edge): Candidate[] => {
        const transition = model.transitions.get(edge)!;
        if (transition.kind !== "adjacent") return [];
        const crossings: Candidate[] = [];
        if (transition.from === occurrence.vertex) crossings.push(crossingCandidate(model, occurrence, sourceStates, edge, "forward", transition.to));
        if (transition.to === occurrence.vertex) crossings.push(crossingCandidate(model, occurrence, sourceStates, edge, "backward", transition.from));
        return crossings;
      });
    });
  },
  footprint: localFootprint,
  apply: enterTarget,
  instruction(model, configuration, candidate) {
    if (candidate.direction !== "forward" && candidate.direction !== "backward") {
      throw new Error(`AdjacentTransition ${candidate.edge} candidate requires direction "forward" or "backward"`);
    }
    const source = journeyOccurrence(configuration, candidate.source);
    return {
      instruction: {
        kind: "transition", transition: candidate.edge,
        direction: operabilityDirection[candidate.direction],
        sourceStates: activeSourceStates(model, configuration, source)
      },
      occurrence: source.id,
      entry: source.entry
    };
  }
};
