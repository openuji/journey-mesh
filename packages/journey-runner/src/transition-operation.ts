import type { JourneyPlan, TransitionPlanOperation } from "@openuji/journey-execution-model";

type UncheckedTransition = Partial<Record<"surface" | "activation" | "materializations", unknown>>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Why a plan has a transition that is neither activation-backed nor materialization-only, if it has one. A Surface
 * and an activation are present together as objects, or both absent; without them the transition declares at least
 * one materialization. Plans are data from outside the type system, so every boundary that accepts one checks this.
 */
export function planTransitionProblem(plan: Pick<JourneyPlan, "operations">): string | undefined {
  for (const operation of plan.operations) {
    const problem = isObject(operation) && operation.kind === "transition" ? transitionOperationProblem(operation) : undefined;
    if (problem) return problem;
  }
  return undefined;
}

function transitionOperationProblem(operation: TransitionPlanOperation): string | undefined {
  const where = `Transition operation ${operation.id}`;
  const raw = operation as UncheckedTransition;
  return commandProblem(raw, where) ?? materializationsProblem(raw, where);
}

function commandProblem(raw: UncheckedTransition, where: string): string | undefined {
  if (raw.surface === null || raw.activation === null) return `${where} has a null Surface or activation; a transition without a Command omits both`;
  if ((raw.surface === undefined) !== (raw.activation === undefined)) {
    return `${where} has ${raw.surface === undefined ? "an activation without a Surface" : "a Surface without an activation"}`;
  }
  if (raw.surface === undefined) return undefined;
  if (!isObject(raw.surface)) return `${where} has a Surface that is not an object`;
  if (!isObject(raw.activation) || !Array.isArray(raw.activation.requiredInputModalityProfiles)) {
    return `${where} has an activation without a list of required InputModalityProfiles`;
  }
  return undefined;
}

function materializationsProblem(raw: UncheckedTransition, where: string): string | undefined {
  const value = raw.materializations;
  if (value === undefined) return raw.activation === undefined ? `${where} has neither a Command activation nor a declared materialization` : undefined;
  if (!Array.isArray(value)) return `${where} has materializations that are not a list`;
  if (raw.activation === undefined && value.length === 0) return `${where} has neither a Command activation nor a declared materialization`;
  const ids = new Set<string>();
  for (const [index, item] of value.entries()) {
    if (!isMaterialization(item)) return `${where}: materializations[${index}] is not a TransitionMaterialization with an id, a modality and steps`;
    if (ids.has(item.id)) return `${where} declares TransitionMaterialization ${item.id} twice`;
    ids.add(item.id);
  }
  return undefined;
}

function isMaterialization(item: unknown): item is { id: string } {
  return isObject(item) && typeof item.id === "string" && item.id.length > 0
    && isObject(item.modality) && typeof item.modality.id === "string" && Array.isArray(item.steps);
}
