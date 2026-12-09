// Structural validity of an ED document graph: what the pinned specification requires of a document, and nothing
// about what this binding can execute. A document that only uses features the binding cannot run is still valid here.
import type { ResolvedUjgDocumentGraph } from "../../document.js";
import { edGraph, type GraphRule, type NodeRule } from "./graph.js";
import { conditionRules } from "./rules/condition.js";
import { graphNodeRules, graphRules } from "./rules/graph.js";
import { operabilityNodeRules, operabilityRules } from "./rules/operability.js";
import { scenarioRules } from "./rules/scenario.js";

const nodeRules: readonly NodeRule[] = [...graphNodeRules, ...operabilityNodeRules];
const documentRules: readonly GraphRule[] = [...graphRules, ...operabilityRules, ...scenarioRules, ...conditionRules];

export function validateEdGraph(input: ResolvedUjgDocumentGraph): void {
  const graph = edGraph(input);
  for (const item of graph.nodes) for (const rule of nodeRules) rule(item, graph);
  for (const rule of documentRules) rule(graph);
}
