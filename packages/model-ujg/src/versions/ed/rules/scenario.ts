// Scenario structural rules. A Scenario's Steps are the Steps whose `scenario` references it.
import type { UjgNode } from "../../../document.js";
import { invalid } from "../../../errors.js";
import { has, node, type EdGraph, type GraphRule, type NodeRule } from "../graph.js";
import { requires } from "./core.js";

function stepsOf(graph: EdGraph, scenario: string): UjgNode[] {
  return graph.ofType("Step").filter((step) => step.scenario === scenario);
}

/** Scenario rule 3, Step rule 4 and sequencing rules 1-3: one root and one connected, acyclic `previous` chain. */
export function orderedSteps(graph: EdGraph, scenario: string): UjgNode[] {
  const steps = stepsOf(graph, scenario);
  if (!steps.length) invalid(`${scenario}: a Scenario must contain at least one Step`);
  const roots = steps.filter((step) => step.previous === undefined);
  if (roots.length !== 1) invalid(`${scenario}: a Scenario must have exactly one root Step`);
  const successors = new Map<string, UjgNode>();
  for (const step of steps) if (step.previous !== undefined) {
    if (node(graph.index, step.previous).scenario !== scenario) invalid(`${step["@id"]}.previous must reference a Step of ${scenario}`);
    if (successors.has(step.previous as string)) invalid(`${step.previous as string}: a Step must not have more than one successor`);
    successors.set(step.previous as string, step);
  }
  const chain: UjgNode[] = [];
  for (let current: UjgNode | undefined = roots[0]; current && !chain.includes(current); current = successors.get(current["@id"])) chain.push(current);
  if (chain.length !== steps.length) invalid(`${scenario}: its Steps must form a single connected, acyclic chain`);
  return chain;
}

const checkSequences: GraphRule = (graph) => {
  for (const scenario of graph.ofType("Scenario")) orderedSteps(graph, scenario["@id"]);
};

/** Scenario rule 5: recursive Scenario references do not form cycles. */
const checkScenarioCycles: GraphRule = (graph) => {
  const done = new Set<string>();
  const visit = (scenario: string, path: readonly string[]): void => {
    if (path.includes(scenario)) invalid(`Scenario reference cycle: ${[...path, scenario].join(" -> ")}`);
    if (done.has(scenario)) return;
    for (const step of stepsOf(graph, scenario)) {
      const subject = node(graph.index, step.subject);
      if (has(subject, "Scenario")) visit(subject["@id"], [...path, scenario]);
    }
    done.add(scenario);
  };
  for (const scenario of graph.ofType("Scenario")) visit(scenario["@id"], []);
};

export const scenarioNodeRules: readonly NodeRule[] = [requires({ Step: ["scenario", "subject"] })];
export const scenarioRules: readonly GraphRule[] = [checkSequences, checkScenarioCycles];
