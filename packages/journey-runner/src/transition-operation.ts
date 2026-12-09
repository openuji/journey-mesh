import type { JourneyPlan, TransitionPlanOperation } from "@openuji/journey-execution-model";

// The runner stays free of external runtime imports, so structural transition validation lives here.
type UncheckedTransition = Partial<Record<"interaction" | "observation", unknown>>;
type UncheckedInteraction = Partial<Record<"kind" | "requiredInputModalityProfiles" | "materializations", unknown>>;
type UncheckedObservation = Partial<Record<"surface" | "event" | "bindings", unknown>>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

/**
 * Why a plan has a structurally invalid transition operation, if it has one. Every transition
 * declares `interaction` (`none` or `input` with required InputModalityProfiles and/or declared
 * TransitionMaterializations) and an optional `observation` (`surface`, `event`, `bindings`).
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
  return interactionProblem(raw.interaction, where) ?? observationProblem(raw.observation, where);
}

function interactionProblem(value: unknown, where: string): string | undefined {
  if (!isObject(value)) return `${where} must declare an interaction object`;
  const raw = value as UncheckedInteraction;
  if (raw.kind === "none") {
    if (raw.requiredInputModalityProfiles !== undefined || raw.materializations !== undefined) {
      return `${where} has interaction kind "none" and must not declare requiredInputModalityProfiles or materializations`;
    }
    return undefined;
  }
  if (raw.kind !== "input") return `${where} has unsupported interaction kind ${String(raw.kind)}`;
  return inputModalityProfilesProblem(raw.requiredInputModalityProfiles, where)
    ?? materializationsProblem(raw.materializations, where, raw.requiredInputModalityProfiles === undefined);
}

function inputModalityProfilesProblem(value: unknown, where: string): string | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    return `${where} has requiredInputModalityProfiles that must be a non-empty list`;
  }
  for (const [index, item] of value.entries()) {
    if (!isInputModalityProfile(item)) {
      return `${where}: requiredInputModalityProfiles[${index}] is not an InputModalityProfile with an id and modalities`;
    }
  }
  return undefined;
}

function materializationsProblem(value: unknown, where: string, requireNonEmpty: boolean): string | undefined {
  if (!Array.isArray(value)) return `${where} has materializations that are not a list`;
  if (requireNonEmpty && value.length === 0) {
    return `${where} declares neither required InputModalityProfiles nor a TransitionMaterialization`;
  }
  const ids = new Set<string>();
  for (const [index, item] of value.entries()) {
    if (!isMaterialization(item)) {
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
  const raw = value as UncheckedObservation;
  if (!isObject(raw.surface) || !isNonEmptyString(raw.surface.id)) {
    return `${where} has an observation without a valid Surface`;
  }
  if (!isObject(raw.event) || !isNonEmptyString(raw.event.id)) {
    return `${where} has an observation without a valid ObservationEvent`;
  }
  if (!Array.isArray(raw.bindings)) {
    return `${where} has an observation without a bindings list`;
  }
  return undefined;
}

function isInputModalityProfile(item: unknown): boolean {
  return isObject(item)
    && isNonEmptyString(item.id)
    && Array.isArray(item.modalities)
    && item.modalities.length > 0
    && item.modalities.every((modality) => isObject(modality) && isNonEmptyString(modality.id));
}

function isMaterialization(item: unknown): item is { id: string } {
  return isObject(item)
    && isNonEmptyString(item.id)
    && isObject(item.modality)
    && isNonEmptyString(item.modality.id)
    && Array.isArray(item.steps);
}
