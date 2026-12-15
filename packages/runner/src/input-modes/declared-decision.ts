import type {
  InputModalityDecision,
  MovementModalities,
  RequiredMovement,
  TransitionInputInteraction,
  ResolvedInputModality,
  ResolvedInputModalityProfile,
  ResolvedTransitionMaterialization,
  TransitionPlanOperation
} from "@journey-mesh/execution-model";
import type { JourneySessionContext } from "../executors/contracts.js";

/**
 * The decision the model authorizes for `operation`. A modality selector chooses among declared alternatives;
 * it never defines them: the InputModalityProfile, modality, materialization and fallbacks are taken from the
 * operation's `interaction` by `id`, so an undeclared choice is rejected and an altered copy of a declared one
 * is replaced by the declaration.
 */
export function declaredInputModalityDecision(
  operation: TransitionPlanOperation,
  selected: unknown,
  inputModeId: string
): InputModalityDecision {
  const where = `Transition ${operation.transition.id} in input mode ${inputModeId}`;
  const { interaction } = operation;
  if (interaction.kind !== "input") throw new Error(`${where}: transition requires no user input`);
  const decision = declaredChoice(interaction, selected, inputModeId, where);
  const { fallbacks } = (selected ?? {}) as { fallbacks?: unknown };
  return fallbacks === undefined ? decision : Object.freeze({ ...decision, fallbacks: declaredFallbacks(interaction, fallbacks, where) });
}

/** Select and authorize the decision for `operation` under `context.inputMode`, or `undefined` when it takes no input. */
export async function selectDeclaredDecision(
  operation: TransitionPlanOperation,
  context: JourneySessionContext
): Promise<InputModalityDecision | undefined> {
  if (operation.interaction.kind !== "input") return undefined;
  if (!context.inputMode.selectInputModality) {
    throw new Error(`Input mode ${context.inputMode.id} has no input modality selector for transition ${operation.transition.id}`);
  }
  return declaredInputModalityDecision(operation, await context.inputMode.selectInputModality(operation, context), context.inputMode.id);
}

/**
 * The modalities the model authorizes for materialising `movement`. A modality selector chooses
 * among the movement's required InputModalityProfiles and the offered modalities; it never
 * invents an unoffered modality or one forbidden by a required InputModalityProfile.
 */
export function declaredMovementModalities(
  movement: RequiredMovement, selected: unknown, availableModalities: readonly string[], inputModeId: string
): MovementModalities {
  const where = `Transition ${movement.transition.id} in input mode ${inputModeId}`;
  const { canonical, fallbacks } = parseMovementModalities(selected, where);
  if (!availableModalities.includes(canonical)) throw new Error(`${where}: the selector chose modality ${canonical}, which is not available to materialise`);
  for (const id of fallbacks) if (!availableModalities.includes(id)) throw new Error(`${where}: the selector chose fallback modality ${id}, which is not available to materialise`);
  requirePermittedModalities(movement, canonical, fallbacks, where);
  return Object.freeze({ canonical, fallbacks: Object.freeze(fallbacks) });
}

function parseMovementModalities(selected: unknown, where: string): MovementModalities {
  const raw = (typeof selected === "object" && selected !== null ? selected : {}) as { canonical?: unknown; fallbacks?: unknown };
  if (typeof raw.canonical !== "string" || !raw.canonical.trim()) throw new Error(`${where}: the modality selector returned no valid canonical modality`);
  if (!Array.isArray(raw.fallbacks) || raw.fallbacks.some((item) => typeof item !== "string" || !item.trim())) {
    throw new Error(`${where}: the modality selector returned fallback modalities that are not a list of modality IDs`);
  }
  return { canonical: raw.canonical, fallbacks: [...new Set(raw.fallbacks as string[])] };
}

function requirePermittedModalities({ requiredInputModalityProfiles }: Pick<TransitionInputInteraction, "requiredInputModalityProfiles">, canonical: string, fallbacks: readonly string[], where: string): void {
  if (!requiredInputModalityProfiles.length) return;
  const inputModalityProfile = requiredInputModalityProfiles.find((item) => allows(item, { id: canonical }));
  if (!inputModalityProfile) throw new Error(`${where}: no required InputModalityProfile allows ${canonical}`);
  if (inputModalityProfile.modalities.length !== 1) throw new Error(`${where}: InputModalityProfile ${inputModalityProfile.id} must contain exactly one modality for v1 execution`);
  for (const id of fallbacks) {
    if (!requiredInputModalityProfiles.some((item) => allows(item, { id }))) throw new Error(`${where}: the selector chose fallback modality ${id}, but no required InputModalityProfile allows it`);
  }
}

/** The decision for each fallback of `decision`, in order. Each may continue with the ones after it. */
export function fallbackDecisions(
  operation: TransitionPlanOperation, { inputModeId, fallbacks = [] }: InputModalityDecision
): readonly (InputModalityDecision & Required<Pick<InputModalityDecision, "materialization">>)[] {
  const inputModalityProfiles = operation.interaction.kind === "input" ? operation.interaction.requiredInputModalityProfiles : [];
  return fallbacks.map((materialization, index) => {
    const { modality } = materialization;
    const inputModalityProfile = inputModalityProfiles.find((item) => allows(item, modality));
    return Object.freeze({ inputModeId, modality, ...(inputModalityProfile ? { inputModalityProfile } : {}), materialization, fallbacks: fallbacks.slice(index + 1) });
  });
}

const allows = ({ modalities }: ResolvedInputModalityProfile, { id }: ResolvedInputModality): boolean => modalities.some((modality) => modality.id === id);

function declaredFallbacks(
  { fallbacks = [], requiredInputModalityProfiles }: TransitionInputInteraction, selected: unknown, where: string
): readonly ResolvedTransitionMaterialization[] {
  if (!Array.isArray(selected)) throw new Error(`${where}: the modality selector returned fallbacks that are not a list`);
  return Object.freeze(selected.map((item: { id?: unknown } | null) => {
    const fallback = fallbacks.find(({ id }) => id === item?.id);
    if (!fallback) throw new Error(`${where}: the selector chose fallback ${String(item?.id)}, which the transition does not declare`);
    if (requiredInputModalityProfiles.length && !requiredInputModalityProfiles.some((item) => allows(item, fallback.modality))) {
      throw new Error(`${where}: the selector chose fallback ${fallback.id}, but no required InputModalityProfile allows ${fallback.modality.id}`);
    }
    return fallback;
  }));
}

function declaredChoice(
  interaction: TransitionInputInteraction, selected: unknown, inputModeId: string, where: string
): InputModalityDecision {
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
