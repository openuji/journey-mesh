// Movements this binding discovers but cannot perform yet. They stay visible as candidates so that a policy never
// mistakes an unsupported movement for the absence of one.
import { edgeFields, entryTransitionsAt, sourceFields, type DiscoveryMoveRule, type UnsupportedCandidate } from "../candidates.js";
import { activeJourneys } from "../configuration.js";
import { localFootprint } from "../footprint.js";

/** OutgoingTransitions from a current State. */
export const entryTransitionRule: DiscoveryMoveRule = {
  rule: "entry-transition",
  executable: false,
  candidates(model, configuration) {
    return activeJourneys(configuration).flatMap((occurrence) => entryTransitionsAt(model, occurrence, "outgoing").map((item): UnsupportedCandidate => ({
      rule: "entry-transition", ...sourceFields(occurrence), ...edgeFields(model, item),
      required: false, supported: false, reason: "OutgoingTransition execution is not implemented"
    })));
  },
  footprint: localFootprint
};

/** Member transitions of a StateCollection whose member is current. */
export const stateCollectionRule: DiscoveryMoveRule = {
  rule: "state-collection",
  executable: false,
  candidates(model, configuration) {
    return activeJourneys(configuration).flatMap((occurrence) => [...model.stateCollections.values()].filter((collection) => collection.member === occurrence.vertex).flatMap((collection) => collection.memberTransitions.map((edge): UnsupportedCandidate => ({
      rule: "state-collection", edge, ...sourceFields(occurrence), target: occurrence.vertex,
      conditionSets: [], required: false, supported: false, reason: `StateCollection ${collection.id} execution is not implemented`
    }))));
  },
  footprint: localFootprint
};
