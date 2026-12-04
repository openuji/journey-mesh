import type {
  InputModalityDecision,
  ResolvedInputModality,
  ResolvedTransitionMaterialization,
  TransitionPlanOperation
} from "@openuji/journey-execution-model";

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
  const choice = selectedIds(selected, where);
  const inputModalityProfile = operation.activation.requiredInputModalityProfiles.find((item) => item.id === choice.inputModalityProfileId);
  if (!inputModalityProfile) throw new Error(`${where}: the selector chose InputModalityProfile ${choice.inputModalityProfileId}, which the transition does not require`);
  const modality = inputModalityProfile.modalities.find((item) => item.id === choice.modalityId);
  if (!modality) throw new Error(`${where}: the selector chose modality ${choice.modalityId}, which InputModalityProfile ${inputModalityProfile.id} does not declare`);
  const materialization = declaredMaterialization(operation, choice.materializationId, modality, where);
  return Object.freeze({ inputModeId, inputModalityProfile, modality, ...(materialization ? { materialization } : {}) });
}

type SelectedIds = Readonly<{ inputModalityProfileId: string; modalityId: string; materializationId?: string }>;

function selectedIds(selected: unknown, where: string): SelectedIds {
  const decision = selected as { inputModalityProfile?: { id?: unknown }; modality?: { id?: unknown }; materialization?: { id?: unknown } } | null;
  const inputModalityProfileId = decision?.inputModalityProfile?.id;
  const modalityId = decision?.modality?.id;
  const materializationId = decision?.materialization?.id;
  if (typeof inputModalityProfileId !== "string" || typeof modalityId !== "string" || (decision?.materialization !== undefined && typeof materializationId !== "string")) {
    throw new Error(`${where}: the modality selector returned no valid input modality decision`);
  }
  return materializationId === undefined ? { inputModalityProfileId, modalityId } : { inputModalityProfileId, modalityId, materializationId: materializationId as string };
}

function declaredMaterialization(
  operation: TransitionPlanOperation,
  id: string | undefined,
  modality: ResolvedInputModality,
  where: string
): ResolvedTransitionMaterialization | undefined {
  if (id === undefined) return undefined;
  const materialization = (operation.materializations ?? []).find((item) => item.id === id);
  if (!materialization) throw new Error(`${where}: the selector chose TransitionMaterialization ${id}, which the transition does not declare`);
  if (materialization.modality.id !== modality.id) {
    throw new Error(`${where}: TransitionMaterialization ${id} is performed through ${materialization.modality.id}, not the selected ${modality.id}`);
  }
  return materialization;
}
