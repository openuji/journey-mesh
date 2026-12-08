// Movements this binding discovers but cannot perform yet. They stay visible as candidates so that a policy never
// mistakes an unsupported movement for the absence of one.
import { edgeFields, entryTransitionsAt, type DiscoveryMoveRule, type UnsupportedCandidate } from "../candidates.js";
import { activeJourneys } from "../configuration.js";
import { localFootprint } from "../footprint.js";

/** OutgoingTransitions from a current State. */
export const entryTransitionRule: DiscoveryMoveRule = {
  rule: "entry-transition",
  executable: false,
  candidates(model, configuration) {
    return activeJourneys(configuration).flatMap((occurrence) => entryTransitionsAt(model, occurrence, "outgoing").map((item): UnsupportedCandidate => ({
      rule: "entry-transition", source: occurrence.id, sourceVertex: occurrence.vertexOccurrence, ...edgeFields(model, item),
      required: false, supported: false, reason: "OutgoingTransition execution is not implemented"
    })));
  },
  footprint: localFootprint
};

/** AdjacentTransitions in both directions from a current vertex. */
export const adjacencyRule: DiscoveryMoveRule = {
  rule: "adjacent",
  executable: false,
  candidates(model, configuration) {
    return activeJourneys(configuration).flatMap((occurrence) => model.journeys.get(occurrence.journey)!.transitions.flatMap((edge): UnsupportedCandidate[] => {
      const transition = model.transitions.get(edge)!;
      if (transition.kind !== "adjacent") return [];
      const directions = ([["forward", transition.from], ["backward", transition.to]] as const).filter(([, vertex]) => vertex === occurrence.vertex).map(([direction]) => direction);
      return directions.map((direction): UnsupportedCandidate => ({
        rule: "adjacent", edge, source: occurrence.id, sourceVertex: occurrence.vertexOccurrence, direction,
        target: direction === "forward" ? transition.to : transition.from, conditionSets: [], required: false, supported: false,
        reason: "AdjacentTransition execution is not implemented yet"
      }));
    }));
  },
  footprint: localFootprint
};

/** Member transitions of a StateCollection whose member is current. */
export const stateCollectionRule: DiscoveryMoveRule = {
  rule: "state-collection",
  executable: false,
  candidates(model, configuration) {
    return activeJourneys(configuration).flatMap((occurrence) => [...model.stateCollections.values()].filter((collection) => collection.member === occurrence.vertex).flatMap((collection) => collection.memberTransitions.map((edge): UnsupportedCandidate => ({
      rule: "state-collection", edge, source: occurrence.id, sourceVertex: occurrence.vertexOccurrence, target: occurrence.vertex,
      conditionSets: [], required: false, supported: false, reason: `StateCollection ${collection.id} execution is not implemented`
    }))));
  },
  footprint: localFootprint
};
