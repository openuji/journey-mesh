// AdjacentTransition: bidirectional crossing across a shared border between neighboring local vertices of the same
// Journey. Supported in a crossing direction when at least one applicable TransitionMaterialization is declared for it.
import { matchingMaterializations, type Id, type ModelMaterialization, type UjgModel } from "../../model/model.js";
import { sourceFields, type Candidate, type ExecutableMoveRule } from "../candidates.js";
import { activeJourneys, journeyOccurrence, nestedIn, type Configuration, type JourneyOccurrence } from "../configuration.js";
import { localFootprint } from "../footprint.js";
import { enterTarget } from "./transition.js";

const operabilityDirections = { forward: "operability:forward", backward: "operability:backward" } as const;

function directionOf(direction: Candidate["direction"], edge: Id): NonNullable<ModelMaterialization["direction"]> {
  if (direction === "forward" || direction === "backward") return operabilityDirections[direction];
  throw new Error(`AdjacentTransition ${edge} candidate requires direction "forward" or "backward"`);
}

/** Active nested leaf States of a CompositeState occurrence (excluding exited/non-State occurrences), or the State itself. */
function activeSourceStates(model: UjgModel, configuration: Configuration, occurrence: JourneyOccurrence): readonly Id[] {
  const vertex = model.vertices.get(occurrence.vertex);
  if (vertex?.kind === "state") return Object.freeze([occurrence.vertex]);
  if (vertex?.kind !== "composite") return Object.freeze([]);
  const states = nestedIn(configuration, occurrence.vertexOccurrence).journeys
    .map((id) => journeyOccurrence(configuration, id))
    .filter((child) => child.status === "active" && !configuration.composites.has(child.vertexOccurrence) && model.vertices.get(child.vertex)?.kind === "state")
    .map((child) => child.vertex);
  return Object.freeze([...new Set(states)].sort());
}

function candidateFor(
  model: UjgModel,
  configuration: Configuration,
  occurrence: JourneyOccurrence,
  edge: Id,
  direction: "forward" | "backward",
  target: Id
): Candidate {
  const opDirection = operabilityDirections[direction];
  const sourceStates = activeSourceStates(model, configuration, occurrence);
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
    return activeJourneys(configuration).flatMap((occurrence) =>
      model.journeys.get(occurrence.journey)!.transitions.flatMap((edge): Candidate[] => {
        const transition = model.transitions.get(edge)!;
        if (transition.kind !== "adjacent") return [];
        const crossings: readonly (readonly ["forward" | "backward", Id, Id])[] = [
          ["forward", transition.from, transition.to],
          ["backward", transition.to, transition.from]
        ];
        return crossings
          .filter(([, source]) => source === occurrence.vertex)
          .map(([direction, , target]) => candidateFor(model, configuration, occurrence, edge, direction, target));
      })
    );
  },
  footprint: localFootprint,
  apply(model, configuration, candidate) {
    journeyOccurrence(configuration, candidate.source);
    return enterTarget(model, configuration, candidate);
  },
  instruction(model, configuration, candidate) {
    const source = journeyOccurrence(configuration, candidate.source);
    return {
      instruction: {
        kind: "transition",
        transition: candidate.edge,
        direction: directionOf(candidate.direction, candidate.edge),
        sourceStates: activeSourceStates(model, configuration, source)
      },
      occurrence: source.id,
      entry: source.entry
    };
  }
};
