// Movements this binding discovers but cannot perform yet. They stay visible as candidates so that a policy never
// mistakes an unsupported movement for the absence of one.
import type { ModelEntryTransition, UjgModel } from "../../model/model.js";
import { conditionSetsOf, type Candidate, type MoveRule } from "../candidates.js";
import { activeConstraint, canMove, withinScope, type Configuration, type JourneyOccurrence } from "../configuration.js";

const active = (configuration: Configuration) => [...configuration.journeys.values()].filter((item) => canMove(configuration, item));

/** OutgoingTransitions from a current State. */
export const entryTransitionRule: MoveRule = {
  rule: "entry-transition",
  candidates(model, configuration) {
    const constraint = activeConstraint(configuration);
    return active(configuration).flatMap((occurrence) => entryTransitionsAt(model, occurrence).filter((item) => item.kind === "outgoing").map((item): Candidate => {
      const reason = constraint && withinScope(configuration, occurrence.id, constraint.scope)
        ? `leaving ${constraint.description} via OutgoingTransition ${item.id} at ${occurrence.id} is not supported`
        : "OutgoingTransition execution is not implemented";
      return {
        rule: "entry-transition", edge: item.id, source: occurrence.id, sourceVertex: occurrence.vertexOccurrence,
        ...(item.toEntry ? { toEntry: item.toEntry } : {}), ...(item.command ? { command: item.command } : {}), ...(item.condition ? { guard: item.condition } : {}),
        conditionSets: conditionSetsOf(model, item.id), required: false, supported: false, reason
      };
    }));
  }
};

function entryTransitionsAt(model: UjgModel, occurrence: JourneyOccurrence): ModelEntryTransition[] {
  const vertex = model.vertices.get(occurrence.vertex);
  return vertex?.kind === "state" ? vertex.toEntryTransitions.map((id) => model.entryTransitions.get(id)!) : [];
}

/** AdjacentTransitions in both directions from a current vertex. */
export const adjacencyRule: MoveRule = {
  rule: "adjacent",
  candidates(model, configuration) {
    return active(configuration).flatMap((occurrence) => model.journeys.get(occurrence.journey)!.transitions.flatMap((edge): Candidate[] => {
      const transition = model.transitions.get(edge)!;
      if (transition.kind !== "adjacent") return [];
      const directions = ([["forward", transition.from], ["backward", transition.to]] as const).filter(([, vertex]) => vertex === occurrence.vertex).map(([direction]) => direction);
      return directions.map((direction) => ({
        rule: "adjacent", edge, source: occurrence.id, sourceVertex: occurrence.vertexOccurrence, direction,
        target: direction === "forward" ? transition.to : transition.from, conditionSets: [], required: false, supported: false,
        reason: "AdjacentTransition execution is not implemented yet"
      }));
    }));
  }
};

/** Member transitions of a StateCollection whose member is current. */
export const stateCollectionRule: MoveRule = {
  rule: "state-collection",
  candidates(model, configuration) {
    return active(configuration).flatMap((occurrence) => [...model.stateCollections.values()].filter((collection) => collection.member === occurrence.vertex).flatMap((collection) => collection.memberTransitions.map((edge): Candidate => ({
      rule: "state-collection", edge, source: occurrence.id, sourceVertex: occurrence.vertexOccurrence, target: occurrence.vertex,
      conditionSets: [], required: false, supported: false, reason: `StateCollection ${collection.id} execution is not implemented`
    }))));
  }
};
