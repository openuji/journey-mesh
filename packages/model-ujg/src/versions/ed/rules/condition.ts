// Condition structural rules. Predicates are never interpreted here.
import type { UjgNode } from "../../../document.js";
import { invalid } from "../../../errors.js";
import { node, refs, type EdGraph, type GraphRule, type NodeRule } from "../graph.js";
import { requires } from "./core.js";

/** The vertices a transition leaves from: its own `from`, or the States that offer it as an entry transition. */
const sourcesOf = (graph: EdGraph, transition: UjgNode): readonly string[] =>
  [...refs(transition.from), ...graph.offering.get(transition["@id"]) ?? []];

/** Condition rules: every member has exactly one `condition`, and all members share a common source State. */
const checkConditionalSets: GraphRule = (graph) => {
  for (const set of graph.ofType("ConditionalTransitionSet")) {
    const members = refs(set.conditionTransitions).map((ref) => node(graph.index, ref));
    for (const member of members) if (refs(member.condition).length !== 1) invalid(`${member["@id"]}: a transition in ${set["@id"]} must have exactly one condition`);
    const common = members.map((member) => sourcesOf(graph, member)).reduce((left, right) => left.filter((id) => right.includes(id)));
    if (!common.length) invalid(`${set["@id"]}: its transitions must share a common source State`);
  }
};

export const conditionNodeRules: readonly NodeRule[] = [requires({ ConditionalTransitionSet: ["conditionTransitions"] })];
export const conditionRules: readonly GraphRule[] = [checkConditionalSets];
