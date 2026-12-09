import type {
  InputModalityDecision,
  ResolvedInputModality,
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
  if (interaction.kind !== "input") throw new Error(`${where}: transition requires no user input`);
  const raw = (typeof selected === "object" && selected !== null ? selected : {}) as {
    inputModalityProfile?: { id?: unknown } | null;
    modality?: { id?: unknown } | null;
    materialization?: { id?: unknown } | null;
  };
  const modalityId = raw.modality?.id;
  const materializationId = raw.materialization?.id;
  if (typeof modalityId !== "string" || (raw.materialization !== undefined && typeof materializationId !== "string")) {
    throw new Error(`${where}: the modality selector returned no valid input modality decision`);
  }
  if (interaction.requiredInputModalityProfiles.length === 0) {
    if (raw.inputModalityProfile !== undefined) {
      throw new Error(`${where}: the selector chose an InputModalityProfile, but the transition declares no required InputModalityProfiles`);
    }
    if (typeof materializationId !== "string") {
      throw new Error(`${where}: the modality selector returned no valid input modality decision; a transition without required InputModalityProfiles needs a declared TransitionMaterialization`);
    }
    const materialization = declaredMaterialization(interaction.materializations, materializationId, modalityId, where)!;
    return Object.freeze({ inputModeId, modality: materialization.modality, materialization });
  }
  const { inputModalityProfile, modality } = resolveInputModalityProfile(
    interaction.requiredInputModalityProfiles,
    raw.inputModalityProfile?.id,
    modalityId,
    where
  );
  const materialization = declaredMaterialization(interaction.materializations, materializationId as string | undefined, modality.id, where);
  return Object.freeze({ inputModeId, inputModalityProfile, modality, ...(materialization ? { materialization } : {}) });
}

function resolveInputModalityProfile(
  requiredInputModalityProfiles: readonly ResolvedInputModalityProfile[],
  inputModalityProfileId: unknown,
  modalityId: string,
  where: string
): { inputModalityProfile: ResolvedInputModalityProfile; modality: ResolvedInputModality } {
  if (typeof inputModalityProfileId !== "string") {
    throw new Error(`${where}: the modality selector returned no valid input modality decision`);
  }
  const inputModalityProfile = requiredInputModalityProfiles.find((item) => item.id === inputModalityProfileId);
  if (!inputModalityProfile) {
    throw new Error(`${where}: the selector chose InputModalityProfile ${inputModalityProfileId}, which the transition does not require`);
  }
  const modality = inputModalityProfile.modalities.find((item) => item.id === modalityId);
  if (!modality) {
    throw new Error(`${where}: the selector chose modality ${modalityId}, which InputModalityProfile ${inputModalityProfile.id} does not declare`);
  }
  return { inputModalityProfile, modality };
}

function declaredMaterialization(
  materializations: readonly ResolvedTransitionMaterialization[],
  id: string | undefined,
  modalityId: string,
  where: string
): ResolvedTransitionMaterialization | undefined {
  if (id === undefined) return undefined;
  const materialization = materializations.find((item) => item.id === id);
  if (!materialization) {
    throw new Error(`${where}: the selector chose TransitionMaterialization ${id}, which the transition does not declare`);
  }
  if (materialization.modality.id !== modalityId) {
    throw new Error(`${where}: TransitionMaterialization ${id} is performed through ${materialization.modality.id}, not the selected ${modalityId}`);
  }
  return materialization;
}
