import type { JourneyPlan, TransitionPlanOperation } from "@openuji/journey-execution-model";

// Keep this validator local to journey-runner (type-only imports only) so runner-portability stays
// zero-external-runtime-import; host and run-record import it from here.

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasId = (value: unknown): value is Record<string, unknown> & { id: string } =>
  isObject(value) && typeof value.id === "string" && value.id.trim().length > 0;

/**
 * Why a plan has a structurally invalid transition operation, if it has one. Every transition
 * declares `interaction` (`none`, or `input` with concrete `requiredInputModalityProfiles` and
 * `materializations` lists where at least one is non-empty) and an optional `observation`.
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
  const raw = operation as Partial<Record<"interaction" | "observation", unknown>>;
  return interactionProblem(raw.interaction, where) ?? observationProblem(raw.observation, where);
}

function interactionProblem(value: unknown, where: string): string | undefined {
  if (!isObject(value)) return `${where} must declare an interaction object`;
  if (value.kind === "none") {
    return value.requiredInputModalityProfiles !== undefined || value.materializations !== undefined
      ? `${where} has interaction kind "none" and must not declare requiredInputModalityProfiles or materializations`
      : undefined;
  }
  if (value.kind !== "input") return `${where} has unsupported interaction kind ${String(value.kind)}`;
  if (!Array.isArray(value.requiredInputModalityProfiles)) return `${where} has requiredInputModalityProfiles that are not a list`;
  if (!Array.isArray(value.materializations)) return `${where} has materializations that are not a list`;
  if (value.requiredInputModalityProfiles.length === 0 && value.materializations.length === 0) {
    return `${where} declares neither required InputModalityProfiles nor a TransitionMaterialization`;
  }
  return inputModalityProfilesProblem(value.requiredInputModalityProfiles, where) ?? materializationsProblem(value.materializations, where);
}

function inputModalityProfilesProblem(items: readonly unknown[], where: string): string | undefined {
  for (const [index, item] of items.entries()) {
    if (!hasId(item) || !Array.isArray(item.modalities) || item.modalities.length === 0 || !item.modalities.every(hasId)) {
      return `${where}: requiredInputModalityProfiles[${index}] is not an InputModalityProfile with an id and modalities`;
    }
  }
  return undefined;
}

function materializationsProblem(items: readonly unknown[], where: string): string | undefined {
  const ids = new Set<string>();
  for (const [index, item] of items.entries()) {
    if (!hasId(item) || !hasId(item.modality) || !Array.isArray(item.steps)) {
      return `${where}: materializations[${index}] is not a TransitionMaterialization with an id, a modality and steps`;
    }
    if (ids.has(item.id)) return `${where} declares TransitionMaterialization ${item.id} twice`;
    ids.add(item.id);
  }
  return undefined;
}

function observationProblem(value: unknown, where: string): string | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) return `${where} has an observation that is not an object`;
  if (!hasId(value.surface)) return `${where} has an observation without a valid Surface`;
  if (!hasId(value.event)) return `${where} has an observation without a valid ObservationEvent`;
  if (!Array.isArray(value.bindings)) return `${where} has an observation without a bindings list`;
  return undefined;
}
