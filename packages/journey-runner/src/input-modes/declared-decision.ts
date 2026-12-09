import type {
  ActivationBackedTransitionPlanOperation,
  InputModalityDecision,
  MaterializationOnlyInputModalityDecision,
  MaterializationOnlyTransitionPlanOperation,
  ResolvedTransitionMaterialization,
  TransitionPlanOperation
} from "@openuji/journey-execution-model";

/**
 * Whether performing `operation` needs an input modality decision: a transition without Command activation always
 * does, since it is performed only through a selected materialization; an activation-backed one does when its
 * activation event requires input.
 */
export function requiresInputModalityDecision(operation: TransitionPlanOperation): boolean {
  return !operation.activation || operation.activation.requiredInputModalityProfiles.length > 0;
}

/**
 * The decision the model authorizes for `operation`. A modality selector chooses among declared alternatives;
 * it never defines them: the InputModalityProfile, modality and materialization are taken from the operation by `id`, so
 * an undeclared choice is rejected and an altered copy of a declared one is replaced by the declaration.
 */
export function declaredInputModalityDecision(
  operation: TransitionPlanOperation,
  selected: unknown,
  inputModeId: string
): InputModalityDecision {
  const where = `Transition ${operation.transition.id} in input mode ${inputModeId}`;
  return operation.activation
    ? activationBackedDecision(operation, selected, inputModeId, where)
    : materializationOnlyDecision(operation, selected, inputModeId, where);
}

/**
 * A transition without Command activation as `decision` has it performed: through the selected materialization
 * alone. Validating it with an executor's `describeOperation` shows that the executor performs that choice. Undefined
 * for an activation-backed transition.
 */
export function operationAsSelected(
  operation: TransitionPlanOperation,
  decision: InputModalityDecision | undefined
): MaterializationOnlyTransitionPlanOperation | undefined {
  if (operation.activation || !decision?.materialization) return undefined;
  return Object.freeze({ ...operation, materializations: Object.freeze([decision.materialization] as const) });
}

type SelectedIds = Readonly<{ inputModalityProfileId?: unknown; modalityId?: unknown; materializationId?: unknown; hasInputModalityProfile: boolean; hasMaterialization: boolean }>;

function selectedIds(selected: unknown): SelectedIds {
  const decision = (typeof selected === "object" && selected !== null ? selected : {}) as {
    inputModalityProfile?: { id?: unknown } | null; modality?: { id?: unknown } | null; materialization?: { id?: unknown } | null;
  };
  return {
    inputModalityProfileId: decision.inputModalityProfile?.id,
    modalityId: decision.modality?.id,
    materializationId: decision.materialization?.id,
    hasInputModalityProfile: decision.inputModalityProfile !== undefined,
    hasMaterialization: decision.materialization !== undefined
  };
}

function activationBackedDecision(
  operation: ActivationBackedTransitionPlanOperation,
  selected: unknown,
  inputModeId: string,
  where: string
): InputModalityDecision {
  const choice = selectedIds(selected);
  if (typeof choice.inputModalityProfileId !== "string" || typeof choice.modalityId !== "string" || (choice.hasMaterialization && typeof choice.materializationId !== "string")) {
    throw new Error(`${where}: the modality selector returned no valid input modality decision`);
  }
  const inputModalityProfile = operation.activation.requiredInputModalityProfiles.find((item) => item.id === choice.inputModalityProfileId);
  if (!inputModalityProfile) throw new Error(`${where}: the selector chose InputModalityProfile ${choice.inputModalityProfileId}, which the transition does not require`);
  const modality = inputModalityProfile.modalities.find((item) => item.id === choice.modalityId);
  if (!modality) throw new Error(`${where}: the selector chose modality ${choice.modalityId}, which InputModalityProfile ${inputModalityProfile.id} does not declare`);
  const materialization = choice.hasMaterialization ? declaredMaterialization(operation, choice.materializationId as string, modality.id, where) : undefined;
  return Object.freeze({ inputModeId, inputModalityProfile, modality, ...(materialization ? { materialization } : {}) });
}

function materializationOnlyDecision(
  operation: MaterializationOnlyTransitionPlanOperation,
  selected: unknown,
  inputModeId: string,
  where: string
): MaterializationOnlyInputModalityDecision {
  const choice = selectedIds(selected);
  if (choice.hasInputModalityProfile) {
    throw new Error(`${where}: the selector chose an InputModalityProfile, but a transition without Command activation requires none`);
  }
  if (typeof choice.modalityId !== "string" || typeof choice.materializationId !== "string") {
    throw new Error(`${where}: the modality selector returned no valid input modality decision; a transition without Command activation needs a declared TransitionMaterialization`);
  }
  const materialization = declaredMaterialization(operation, choice.materializationId, choice.modalityId, where);
  return Object.freeze({ inputModeId, modality: materialization.modality, materialization });
}

function declaredMaterialization(
  operation: TransitionPlanOperation,
  id: string,
  modalityId: string,
  where: string
): ResolvedTransitionMaterialization {
  const materialization = (operation.materializations ?? []).find((item) => item.id === id);
  if (!materialization) throw new Error(`${where}: the selector chose TransitionMaterialization ${id}, which the transition does not declare`);
  if (materialization.modality.id !== modalityId) {
    throw new Error(`${where}: TransitionMaterialization ${id} is performed through ${materialization.modality.id}, not the selected ${modalityId}`);
  }
  return materialization;
}
