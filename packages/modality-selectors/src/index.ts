import {
  keyboardInputModalityId,
  keyboardTextEntryInputModalityId,
  pointerInputModalityId,
  type InputModalityDecision,
  type ResolvedInputModality,
  type ResolvedInputModalityProfile,
  type ResolvedTransitionMaterialization,
  type TransitionInputInteraction,
  type TransitionPlanOperation
} from "@journey-mesh/execution-model";
import type { JourneySessionContext, JourneyInputMode } from "@journey-mesh/runner";

export type JourneyModalitySelectorScope = Pick<JourneyInputMode, "appliesTo">;

/** How a modality selector chooses among declared TransitionMaterializations. */
export type MaterializationSelectionOptions = {
  /**
   * Materialization IRIs to run when a transition declares several through the selected
   * modality. The first listed candidate wins; source order never decides.
   */
  materializationPreference?: readonly string[];
  /**
   * When true (the default), a transition without a materialization through the selected
   * modality is rejected. Producer text entry is exempt when constrained by an InputModalityProfile:
   * it types at the current focus, and its materialization only declares focus moves reaching the
   * field. When no InputModalityProfile constrains selection, a modality applies only through a
   * declared materialization.
   */
  requireMaterialization?: boolean;
  /**
   * Modalities a failed transition may be continued through besides the selected one, in this order.
   * The InputModalityProfiles of the transition must allow them too. Empty by default.
   */
  fallbackModalities?: readonly string[];
};

export type ModalityPreferenceSelectorOptions = JourneyModalitySelectorScope & MaterializationSelectionOptions & {
  id: string;
  label?: string;
  modalityPreference: readonly string[];
};

/** Select model-defined modalities and declared materializations without translating them into runtime commands. */
export function modalityPreferenceSelector(options: ModalityPreferenceSelectorOptions): JourneyInputMode {
  const preference = Object.freeze([...options.modalityPreference]);
  const selection = Object.freeze({
    materializationPreference: Object.freeze([...(options.materializationPreference ?? [])]),
    requireMaterialization: options.requireMaterialization ?? true,
    fallbackModalities: Object.freeze([...(options.fallbackModalities ?? [])])
  });
  return Object.freeze({
    id: options.id,
    ...(options.label ? { label: options.label } : {}),
    ...(options.appliesTo ? { appliesTo: options.appliesTo } : {}),
    selectInputModality(operation) {
      return selectDecision(options.id, operation, preference, selection);
    }
  });
}

export function defaultModalitySelector(scope: JourneyModalitySelectorScope & MaterializationSelectionOptions = {}): JourneyInputMode {
  return modalityPreferenceSelector({
    ...scope,
    id: "default",
    label: "Default",
    modalityPreference: [
      pointerInputModalityId,
      keyboardInputModalityId,
      keyboardTextEntryInputModalityId
    ]
  });
}

export function keyboardOnlyModalitySelector(scope: JourneyModalitySelectorScope & MaterializationSelectionOptions = {}): JourneyInputMode {
  return modalityPreferenceSelector({
    ...scope,
    id: "keyboard-only",
    label: "Keyboard only",
    modalityPreference: [
      keyboardTextEntryInputModalityId,
      keyboardInputModalityId
    ]
  });
}

/** Choose a modality selector for each touchpoint while retaining one complete journey execution. */
export function touchpointModalitySelector(options: {
  id: string;
  label?: string;
  selectors: Readonly<Record<string, JourneyInputMode>>;
}): JourneyInputMode {
  const selectors = Object.freeze({ ...options.selectors });
  const childContext = (context: JourneySessionContext, selector: JourneyInputMode) => ({ ...context, inputMode: selector });
  return Object.freeze({
    id: options.id,
    ...(options.label ? { label: options.label } : {}),
    async appliesTo(operation, context) {
      const selector = selectors[operation.touchpointId];
      if (!selector) return false;
      return await selector.appliesTo?.(operation, childContext(context, selector)) ?? true;
    },
    async selectInputModality(operation, context) {
      const selector = selectors[operation.touchpointId];
      if (!selector) throw new Error(`No modality selector for touchpoint ${operation.touchpointId}`);
      if (!selector.selectInputModality) {
        throw new Error(`Modality selector ${selector.id} has no input modality selector for transition ${operation.transition.id}`);
      }
      const decision = await selector.selectInputModality(operation, childContext(context, selector));
      return Object.freeze({ ...decision, inputModeId: options.id });
    }
  });
}

function selectDecision(
  inputModeId: string,
  operation: TransitionPlanOperation,
  modalityPreference: readonly string[],
  selection: Required<MaterializationSelectionOptions>
): InputModalityDecision {
  const { interaction } = operation;
  if (interaction.kind !== "input") {
    throw new Error(`Transition ${operation.transition.id} requires no user input`);
  }
  const hasInputModalityProfiles = interaction.requiredInputModalityProfiles.length > 0;
  for (const modalityId of modalityPreference) {
    const match = hasInputModalityProfiles
      ? findInputModalityProfileWithSingleModality(interaction.requiredInputModalityProfiles, modalityId)
      : interaction.materializations.find((candidate) => candidate.modality.id === modalityId);
    if (!match) continue;
    const modality = match.modality;
    const materialization = selectMaterialization(inputModeId, operation, modality, selection);
    const fallbacks = permittedFallbacks(interaction, [modality.id, ...selection.fallbackModalities]);
    return Object.freeze({
      inputModeId,
      modality,
      ...("inputModalityProfile" in match ? { inputModalityProfile: match.inputModalityProfile } : {}),
      ...(materialization ? { materialization } : {}),
      ...(fallbacks ? { fallbacks } : {})
    });
  }
  throw new Error(`No supported input modality for ${operation.transition.id} in input mode ${inputModeId}`);
}

/** The prepared fallbacks this input mode may continue with, by the order of `modalities`. */
function permittedFallbacks(
  { fallbacks, requiredInputModalityProfiles }: TransitionInputInteraction, modalities: readonly string[]
): readonly ResolvedTransitionMaterialization[] | undefined {
  const allowed = (id: string) => !requiredInputModalityProfiles.length || requiredInputModalityProfiles.some((item) => item.modalities.some((modality) => modality.id === id));
  return fallbacks && [...new Set(modalities)].filter(allowed).flatMap((id) => fallbacks.filter(({ modality }) => modality.id === id));
}

/** Choose the one declared materialization to perform; never guess among alternatives. */
export function selectMaterialization(
  inputModeId: string,
  operation: TransitionPlanOperation,
  modality: ResolvedInputModality,
  selection: Required<MaterializationSelectionOptions>
): ResolvedTransitionMaterialization | undefined {
  if (operation.interaction.kind !== "input") return undefined;
  const candidates = operation.interaction.materializations.filter((candidate) => candidate.modality.id === modality.id);
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1) {
    const preferred = selection.materializationPreference.find((id) => candidates.some((candidate) => candidate.id === id));
    if (preferred) return candidates.find((candidate) => candidate.id === preferred);
    throw new Error(
      `Transition ${operation.transition.id} declares ${candidates.length} TransitionMaterializations through ${modality.id} ` +
      `(${candidates.map((candidate) => candidate.id).join(", ")}); list the one to run in input mode ${inputModeId} option materializationPreference`
    );
  }
  const requiresDeclared = operation.interaction.requiredInputModalityProfiles.length === 0
    || (modality.id !== keyboardTextEntryInputModalityId && selection.requireMaterialization);
  if (!requiresDeclared) return undefined;
  throw new Error(
    `Transition ${operation.transition.id} has no TransitionMaterialization through ${modality.id} (input mode ${inputModeId}); ` +
    "declare the steps in the UJG document"
  );
}

function findInputModalityProfileWithSingleModality(
  inputModalityProfiles: readonly ResolvedInputModalityProfile[],
  modalityId: string
): { inputModalityProfile: ResolvedInputModalityProfile; modality: ResolvedInputModality } | undefined {
  for (const inputModalityProfile of inputModalityProfiles) {
    const modality = inputModalityProfile.modalities.find((candidate) => candidate.id === modalityId);
    if (!modality) continue;
    if (inputModalityProfile.modalities.length !== 1) {
      throw new Error(`InputModalityProfile ${inputModalityProfile.id} must contain exactly one modality for v1 execution`);
    }
    return { inputModalityProfile, modality };
  }
  return undefined;
}
