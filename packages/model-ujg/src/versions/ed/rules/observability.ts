// Observability structural rules.
import { invalid } from "../../../errors.js";
import { refs, type GraphRule, type NodeRule } from "../graph.js";
import { requires } from "./core.js";

const checkRequired = requires({
  ObservationBinding: ["observeSurface", "observationEvent", "locators"], ObservableCondition: ["collection", "locators"],
  InputModalityProfile: ["inputModalities"], SurfaceInstanceResolver: ["instanceKeyFeature"]
});

const checkMatchCount: NodeRule = (item) => {
  if (item.expectedMatchCount !== undefined && (!Number.isInteger(item.expectedMatchCount) || Number(item.expectedMatchCount) < 0)) invalid(`${item["@id"]}.expectedMatchCount must be a non-negative integer`);
};

/** An AccessibleLocator constrains at least one property of the object it finds. */
const checkLocators: GraphRule = (graph) => {
  const constraints = ["role", "accessibleName", "accessibleDescription", "accessibleFeatures", "accessibleRelations", "contextLocators"];
  for (const item of graph.ofType("AccessibleLocator")) {
    if (!constraints.some((key) => refs(item[key]).length)) invalid(`${item["@id"]} must constrain an accessible object`);
  }
};

export const observabilityNodeRules: readonly NodeRule[] = [checkRequired, checkMatchCount];
export const observabilityRules: readonly GraphRule[] = [checkLocators];
