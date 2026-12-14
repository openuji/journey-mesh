// Movements this binding discovers but cannot perform yet. They stay visible as candidates so that a policy never
// mistakes an unsupported movement for the absence of one.
import { sourceFields, type DiscoveryMoveRule, type UnsupportedCandidate } from "../candidates.js";
import { activeJourneys } from "../configuration.js";
import { localFootprint } from "../footprint.js";

/** Member transitions of a StateCollection whose member is current. */
export const stateCollectionRule: DiscoveryMoveRule = {
  rule: "state-collection",
  executable: false,
  candidates(model, configuration) {
    return activeJourneys(configuration).flatMap((occurrence) => [...model.graph.stateCollections.values()].filter((collection) => collection.member === occurrence.vertex).flatMap((collection) => collection.memberTransitions.map((edge): UnsupportedCandidate => ({
      rule: "state-collection", edge, ...sourceFields(occurrence), target: occurrence.vertex,
      conditionSets: [], required: false, supported: false, reason: `StateCollection ${collection.id} execution is not implemented`
    }))));
  },
  footprint: localFootprint
};
