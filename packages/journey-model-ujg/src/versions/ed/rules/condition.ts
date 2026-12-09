// Condition module structural rules. Predicates are never interpreted here.
import { invalid, type UjgNode } from "../../../document.js";
import { has, node, refs, type EdGraph, type GraphRule } from "../graph.js";

const entryTransitionClasses = ["CompositionTransition", "OutgoingTransition", "InvokingTransition"] as const;

/** The States a transition leaves from: a Transition's `from`, or the States listing an entry transition. */
export function sourcesOf(graph: EdGraph, transition: UjgNode): string[] {
  if (entryTransitionClasses.some((type) => has(transition, type))) {
    return graph.ofType("State").filter((state) => refs(state.toEntryTransitions).includes(transition["@id"])).map((state) => state["@id"]);
  }
  return refs(transition.from);
}

/** Condition rules: every member has exactly one `condition`, and all members share a common source State. */
const checkConditionalSets: GraphRule = (graph) => {
  for (const set of graph.ofType("ConditionalTransitionSet")) {
    const members = refs(set.conditionTransitions).map((ref) => node(graph.index, ref));
    for (const member of members) if (refs(member.condition).length !== 1) invalid(`${member["@id"]}: a transition in ${set["@id"]} must have exactly one condition`);
    const common = members.map((member) => sourcesOf(graph, member)).reduce((left, right) => left.filter((id) => right.includes(id)));
    if (!common.length) invalid(`${set["@id"]}: its transitions must share a common source State`);
  }
};

export const conditionRules: readonly GraphRule[] = [checkConditionalSets];
