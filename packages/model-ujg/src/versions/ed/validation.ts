// Structural validity of an ED document graph: what the pinned specification requires of a document, and nothing
// about what this binding can execute. A document that only uses features the binding cannot run is still valid here.
// Every domain states its own rules; a domain without a rule beyond the Core term checks has none to list.
import type { ResolvedUjgDocumentGraph } from "../../document.js";
import { edGraph, type GraphRule, type NodeRule } from "./graph.js";
import { conditionNodeRules, conditionRules } from "./rules/condition.js";
import { coreNodeRules } from "./rules/core.js";
import { entryBindingNodeRules } from "./rules/entry-binding.js";
import { graphNodeRules, graphRules } from "./rules/graph.js";
import { observabilityNodeRules, observabilityRules } from "./rules/observability.js";
import { operabilityNodeRules, operabilityRules } from "./rules/operability.js";
import { scenarioNodeRules, scenarioRules } from "./rules/scenario.js";
import { surfaceNodeRules } from "./rules/surface.js";

const nodeRules: readonly NodeRule[] = [
  ...coreNodeRules, ...graphNodeRules, ...surfaceNodeRules, ...conditionNodeRules, ...scenarioNodeRules,
  ...observabilityNodeRules, ...operabilityNodeRules, ...entryBindingNodeRules
];
const documentRules: readonly GraphRule[] = [...graphRules, ...observabilityRules, ...operabilityRules, ...scenarioRules, ...conditionRules];

export function validateEdGraph(input: ResolvedUjgDocumentGraph): void {
  const graph = edGraph(input);
  for (const item of graph.nodes) for (const rule of nodeRules) rule(item, graph);
  for (const rule of documentRules) rule(graph);
}
