import {
  keyboardInputModalityId,
  keyboardTextEntryInputModalityId,
  pointerInputModalityId,
  type InputModalityDecision,
  type MovementModalities,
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
    },
    selectModalities(operation, availableModalities) {
      return selectModalitiesFor(options.id, operation, availableModalities, preference, selection);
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
  const selectorFor = (operation: TransitionPlanOperation) => {
    const selector = selectors[operation.touchpointId];
    if (!selector) throw new Error(`No modality selector for touchpoint ${operation.touchpointId}`);
    return selector;
  };
  return Object.freeze({
    id: options.id,
    ...(options.label ? { label: options.label } : {}),
    async appliesTo(operation, context) {
      const selector = selectors[operation.touchpointId];
      return selector ? await selector.appliesTo?.(operation, childContext(context, selector)) ?? true : false;
    },
    async selectInputModality(operation, context) {
      const selector = selectorFor(operation);
      if (!selector.selectInputModality) throw new Error(`Modality selector ${selector.id} has no input modality selector for transition ${operation.transition.id}`);
      return Object.freeze({ ...await selector.selectInputModality(operation, childContext(context, selector)), inputModeId: options.id });
    },
    async selectModalities(operation, availableModalities, context) {
      const selector = selectorFor(operation);
      if (!selector.selectModalities) throw new Error(`Modality selector ${selector.id} cannot select modalities for materialisation of transition ${operation.transition.id}`);
      return selector.selectModalities(operation, availableModalities, childContext(context, selector));
    }
  });
}

function requireInputInteraction(operation: TransitionPlanOperation): TransitionInputInteraction {
  if (operation.interaction.kind !== "input") throw new Error(`Transition ${operation.transition.id} requires no user input`);
  return operation.interaction;
}

function selectDecision(
  inputModeId: string,
  operation: TransitionPlanOperation,
  modalityPreference: readonly string[],
  selection: Required<MaterializationSelectionOptions>
): InputModalityDecision {
  const interaction = requireInputInteraction(operation);
  const declared = interaction.materializations.map((candidate) => candidate.modality.id);
  const match = selectCanonicalModality(inputModeId, operation.transition.id, interaction, modalityPreference, declared);
  const modality = match.modality ?? interaction.materializations.find((candidate) => candidate.modality.id === match.modalityId)!.modality;
  const materialization = selectMaterialization(inputModeId, operation, modality, selection);
  const fallbacks = permittedFallbacks(interaction, modality.id, selection.fallbackModalities);
  return Object.freeze({
    inputModeId,
    modality,
    ...(match.inputModalityProfile ? { inputModalityProfile: match.inputModalityProfile } : {}),
    ...(materialization ? { materialization } : {}),
    ...(fallbacks ? { fallbacks } : {})
  });
}

function selectModalitiesFor(
  inputModeId: string,
  operation: TransitionPlanOperation,
  availableModalities: readonly string[],
  modalityPreference: readonly string[],
  selection: Required<MaterializationSelectionOptions>
): MovementModalities {
  const interaction = requireInputInteraction(operation);
  const { modalityId } = selectCanonicalModality(inputModeId, operation.transition.id, interaction, modalityPreference, availableModalities);
  if (!availableModalities.includes(modalityId)) {
    throw new Error(`Transition ${operation.transition.id} selects ${modalityId} (input mode ${inputModeId}), which is not available to materialise`);
  }
  const fallbacks = permittedFallbackModalities(interaction, modalityId, selection.fallbackModalities)
    .filter((id) => availableModalities.includes(id));
  return Object.freeze({ canonical: modalityId, fallbacks: Object.freeze(fallbacks) });
}

/** Shared canonical modality choice: preferred single-modality InputModalityProfile when constrained, else preferred available modality. */
function selectCanonicalModality(
  inputModeId: string,
  transitionId: string,
  { requiredInputModalityProfiles }: TransitionInputInteraction,
  modalityPreference: readonly string[],
  availableModalities: readonly string[]
): { modalityId: string; inputModalityProfile?: ResolvedInputModalityProfile; modality?: ResolvedInputModality } {
  const hasInputModalityProfiles = requiredInputModalityProfiles.length > 0;
  for (const modalityId of modalityPreference) {
    if (hasInputModalityProfiles) {
      const match = findInputModalityProfileWithSingleModality(requiredInputModalityProfiles, modalityId);
      if (match) return { modalityId: match.modality.id, ...match };
    } else if (availableModalities.includes(modalityId)) {
      return { modalityId };
    }
  }
  throw new Error(`No supported input modality for ${transitionId} in input mode ${inputModeId}`);
}

/** Modalities this input mode may continue through after `canonical` fails, in order. */
function permittedFallbackModalities(
  { requiredInputModalityProfiles }: TransitionInputInteraction,
  canonical: string,
  fallbackModalities: readonly string[]
): readonly string[] {
  const allowed = (id: string) =>
    !requiredInputModalityProfiles.length ||
    requiredInputModalityProfiles.some((item) => item.modalities.some((modality) => modality.id === id));
  return [...new Set([canonical, ...fallbackModalities])].filter(allowed);
}

/** The prepared fallbacks this input mode may continue with, in permitted modality order. */
function permittedFallbacks(
  interaction: TransitionInputInteraction,
  canonical: string,
  fallbackModalities: readonly string[]
): readonly ResolvedTransitionMaterialization[] | undefined {
  return interaction.fallbacks && permittedFallbackModalities(interaction, canonical, fallbackModalities)
    .flatMap((id) => interaction.fallbacks!.filter(({ modality }) => modality.id === id));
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
