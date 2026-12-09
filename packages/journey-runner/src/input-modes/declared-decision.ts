import type {
  InputModalityDecision,
  ResolvedInputModalityProfile,
  ResolvedTransitionMaterialization,
  TransitionPlanOperation
} from "@openuji/journey-execution-model";

/**
 * The decision the model authorizes for `operation`. A modality selector chooses among declared alternatives;
 * it never defines them: the InputModalityProfile, modality and materialization are taken from the operation's
 * `interaction` by `id`, so an undeclared choice is rejected and an altered copy of a declared one is replaced
 * by the declaration.
 */
export function declaredInputModalityDecision(
  operation: TransitionPlanOperation,
  selected: unknown,
  inputModeId: string
): InputModalityDecision {
  const where = `Transition ${operation.transition.id} in input mode ${inputModeId}`;
  const { interaction } = operation;
  if (interaction.kind !== "input") {
    throw new Error(`${where}: transition requires no user input`);
  }
  const choice = selectedIds(selected);
  if (interaction.requiredInputModalityProfiles) {
    return constrainedDecision(
      interaction.requiredInputModalityProfiles,
      interaction.materializations,
      choice,
      inputModeId,
      where
    );
  }
  return materializedDecision(interaction.materializations, choice, inputModeId, where);
}

type SelectedIds = Readonly<{
  inputModalityProfileId?: unknown;
  modalityId?: unknown;
  materializationId?: unknown;
  hasInputModalityProfile: boolean;
  hasMaterialization: boolean;
}>;

function selectedIds(selected: unknown): SelectedIds {
  const decision = (typeof selected === "object" && selected !== null ? selected : {}) as {
    inputModalityProfile?: { id?: unknown } | null;
    modality?: { id?: unknown } | null;
    materialization?: { id?: unknown } | null;
  };
  return {
    inputModalityProfileId: decision.inputModalityProfile?.id,
    modalityId: decision.modality?.id,
    materializationId: decision.materialization?.id,
    hasInputModalityProfile: decision.inputModalityProfile !== undefined,
    hasMaterialization: decision.materialization !== undefined
  };
}

function constrainedDecision(
  requiredInputModalityProfiles: readonly ResolvedInputModalityProfile[],
  materializations: readonly ResolvedTransitionMaterialization[],
  choice: SelectedIds,
  inputModeId: string,
  where: string
): InputModalityDecision {
  if (typeof choice.inputModalityProfileId !== "string" || typeof choice.modalityId !== "string" || (choice.hasMaterialization && typeof choice.materializationId !== "string")) {
    throw new Error(`${where}: the modality selector returned no valid input modality decision`);
  }
  const inputModalityProfile = requiredInputModalityProfiles.find((item) => item.id === choice.inputModalityProfileId);
  if (!inputModalityProfile) {
    throw new Error(`${where}: the selector chose InputModalityProfile ${choice.inputModalityProfileId}, which the transition does not require`);
  }
  const modality = inputModalityProfile.modalities.find((item) => item.id === choice.modalityId);
  if (!modality) {
    throw new Error(`${where}: the selector chose modality ${choice.modalityId}, which InputModalityProfile ${inputModalityProfile.id} does not declare`);
  }
  const materialization = choice.hasMaterialization
    ? declaredMaterialization(materializations, choice.materializationId as string, modality.id, where)
    : undefined;
  return Object.freeze({ inputModeId, inputModalityProfile, modality, ...(materialization ? { materialization } : {}) });
}

function materializedDecision(
  materializations: readonly ResolvedTransitionMaterialization[],
  choice: SelectedIds,
  inputModeId: string,
  where: string
): InputModalityDecision {
  if (choice.hasInputModalityProfile) {
    throw new Error(`${where}: the selector chose an InputModalityProfile, but the transition declares no required InputModalityProfiles`);
  }
  if (typeof choice.modalityId !== "string" || typeof choice.materializationId !== "string") {
    throw new Error(`${where}: the modality selector returned no valid input modality decision; a transition without required InputModalityProfiles needs a declared TransitionMaterialization`);
  }
  const materialization = declaredMaterialization(materializations, choice.materializationId, choice.modalityId, where);
  return Object.freeze({ inputModeId, modality: materialization.modality, materialization });
}

function declaredMaterialization(
  materializations: readonly ResolvedTransitionMaterialization[],
  id: string,
  modalityId: string,
  where: string
): ResolvedTransitionMaterialization {
  const materialization = materializations.find((item) => item.id === id);
  if (!materialization) {
    throw new Error(`${where}: the selector chose TransitionMaterialization ${id}, which the transition does not declare`);
  }
  if (materialization.modality.id !== modalityId) {
    throw new Error(`${where}: TransitionMaterialization ${id} is performed through ${materialization.modality.id}, not the selected ${modalityId}`);
  }
  return materialization;
}
