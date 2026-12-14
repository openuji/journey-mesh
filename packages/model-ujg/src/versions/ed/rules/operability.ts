// Operability structural rules. Structural validity is independent of whether a materialization can be performed.
import type { UjgNode } from "../../../document.js";
import { invalid } from "../../../errors.js";
import { has, node, refs, type EdGraph, type EdIndex, type GraphRule, type NodeRule } from "../graph.js";
import { requires } from "./core.js";

const required = ["materializationTransition", "materializationModality", "materializationSteps"];
const checkRequired = requires({ TransitionMaterialization: required, FallbackTransitionMaterialization: required });

const stepTypes = ["MoveStep", "ActivationStep", "ShortcutStep"];
const directions = ["operability:forward", "operability:backward"];

const checkKinds: NodeRule = (item) => {
  if (stepTypes.filter((type) => has(item, type)).length > 1) invalid(`${item["@id"]}: materialization step types are exclusive`);
  if (has(item, "TransitionMaterialization") && has(item, "FallbackTransitionMaterialization")) invalid(`${item["@id"]}: a materialization is either a primary or a fallback`);
  if (has(item, "FocusMoveKind") && has(item, "MoveKind")) invalid(`${item["@id"]}: move kind types are exclusive`);
  if (has(item, "MaterializationDirection") && !directions.includes(item["@id"])) invalid(`${item["@id"]}: only forward and backward directions exist`);
};

export const operabilityNodeRules: readonly NodeRule[] = [checkRequired, checkKinds];

/**
 * At most one materialization per transition, direction, input modality and source State. The pinned Operability rule
 * 2 allows one per transition only; this binding keeps one per modality, which the execution model selects by modality,
 * and one per source State of a CompositionTransition listed by several States.
 */
const checkOnePerTransition: GraphRule = (graph) => {
  const seen = new Set<string>();
  for (const material of graph.ofType("TransitionMaterialization")) {
    const key = [material.materializationTransition, material.materializationDirection, material.materializationModality, material.materializationSourceState].join(" ");
    if (seen.has(key)) invalid(`${material.materializationTransition as string} has more than one TransitionMaterialization for one direction and input modality`);
    seen.add(key);
  }
};

/** Operability rule 2: a fallback is an alternative to the primary of the same transition, in the same direction. */
const checkFallbacks: GraphRule = (graph) => {
  const primaries = graph.ofType("TransitionMaterialization");
  for (const fallback of graph.ofType("FallbackTransitionMaterialization")) {
    const alternative = primaries.some((item) => item.materializationTransition === fallback.materializationTransition && item.materializationDirection === fallback.materializationDirection);
    if (!alternative) invalid(`${fallback["@id"]}: a fallback requires a TransitionMaterialization of the same transition and direction`);
  }
};

/** What holds for primary and fallback materializations alike. */
const checkMaterializations: GraphRule = (graph) => {
  const owners = new Map<string, string>();
  for (const material of [...graph.ofType("TransitionMaterialization"), ...graph.ofType("FallbackTransitionMaterialization")]) {
    const transition = node(graph.index, material.materializationTransition);
    checkDirection(material, transition);
    checkSourceState(graph, material, transition);
    checkSteps(graph.index, material, owners);
    orderedSteps(graph.index, material);
  }
  for (const item of graph.nodes) if (stepTypes.some((type) => has(item, type)) && !owners.has(item["@id"])) invalid(`${item["@id"]}: materialization step has no owning materialization`);
};

function checkDirection(material: UjgNode, transition: UjgNode): void {
  const id = material["@id"];
  if (transition.fromExit !== undefined) invalid(`${id}: a transition with fromExit cannot be materialized`);
  if (has(transition, "AdjacentTransition") !== (material.materializationDirection !== undefined)) invalid(`${id}: direction is required exactly for AdjacentTransition`);
}

/** A source State either offers the entry transition or is nested in the transition's source CompositeState. */
function checkSourceState(graph: EdGraph, material: UjgNode, transition: UjgNode): void {
  if (material.materializationSourceState === undefined) return;
  const state = node(graph.index, material.materializationSourceState);
  const left = material.materializationDirection === "operability:backward" ? transition.to : transition.from;
  const source = left === undefined ? undefined : node(graph.index, left);
  const offers = graph.offering.get(transition["@id"])?.includes(state["@id"]);
  const nested = source !== undefined && has(source, "CompositeState") && nestedStates(graph.index, source).has(state["@id"]);
  if (!offers && !nested) invalid(`${material["@id"]}: source State must offer the entry transition or be nested in its source CompositeState`);
}

function checkSteps(index: EdIndex, material: UjgNode, owners: Map<string, string>): void {
  const id = material["@id"];
  const steps = refs(material.materializationSteps);
  const modality = material.materializationModality;
  for (const ref of steps) {
    const step = node(index, ref);
    if (owners.has(ref)) invalid(`${ref}: materialization step belongs to more than one materialization`);
    owners.set(ref, id);
    if (step.previousStep !== undefined && !steps.includes(step.previousStep as string)) invalid(`${id}: predecessor ${step.previousStep as string} is outside the materialization`);
    const kind = step.stepMoveKind === undefined ? undefined : node(index, step.stepMoveKind);
    if (modality === "observability:pointer" && kind && has(kind, "FocusMoveKind")) invalid(`${id}: pointer materializations cannot use focus moves`);
    if (kind?.["@id"] === "operability:pointAt" && modality !== "observability:pointer") invalid(`${id}: pointAt requires pointer modality`);
  }
}

/** Operability rule: `materializationSteps` is unordered; `previousStep` forms one chain from one first step. */
export function orderedSteps(index: EdIndex, material: UjgNode): UjgNode[] {
  const steps = refs(material.materializationSteps).map((ref) => node(index, ref));
  const roots = steps.filter((item) => item.previousStep === undefined);
  if (roots.length !== 1) invalid(`${material["@id"]}: exactly one first step is required`);
  const successors = new Map<string, UjgNode>();
  for (const step of steps) if (step.previousStep !== undefined) {
    if (successors.has(step.previousStep as string)) invalid(`${material["@id"]}: two steps follow the same predecessor`);
    successors.set(step.previousStep as string, step);
  }
  const result: UjgNode[] = [];
  for (let current: UjgNode | undefined = roots[0]; current && !result.includes(current); current = successors.get(current["@id"])) result.push(current);
  if (result.length !== steps.length) invalid(`${material["@id"]}: disconnected or cyclic step chain`);
  return result;
}

function nestedStates(index: EdIndex, composite: UjgNode, seen = new Set<string>()): Set<string> {
  if (seen.has(composite["@id"])) return new Set();
  seen.add(composite["@id"]);
  const result = new Set<string>();
  for (const ref of refs(composite.subjourneys)) for (const stateRef of refs(node(index, ref).states)) {
    result.add(stateRef);
    const state = node(index, stateRef);
    if (has(state, "CompositeState")) nestedStates(index, state, seen).forEach((id) => result.add(id));
  }
  return result;
}

export const operabilityRules: readonly GraphRule[] = [checkOnePerTransition, checkMaterializations, checkFallbacks];
