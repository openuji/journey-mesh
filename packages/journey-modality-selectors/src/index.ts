import {
  keyboardInputModalityId,
  keyboardTextEntryInputModalityId,
  pointerInputModalityId,
  type ActivationBackedTransitionPlanOperation,
  type InputModalityDecision,
  type MaterializationOnlyTransitionPlanOperation,
  type ResolvedInputModality,
  type ResolvedInputModalityProfile,
  type ResolvedTransitionMaterialization,
  type TransitionPlanOperation
} from "@openuji/journey-execution-model";
import type { JourneyExecutionContext, JourneyInputMode } from "@openuji/journey-runner";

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
   * modality is rejected. Producer text entry is exempt: it types at the current focus, and its
   * materialization only declares the focus moves that reach the field. A transition without Command activation
   * is performed only through a materialization, so a modality applies to it only where it declares one.
   */
  requireMaterialization?: boolean;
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
    requireMaterialization: options.requireMaterialization ?? true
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
  const childContext = (context: JourneyExecutionContext, selector: JourneyInputMode) => ({ ...context, inputMode: selector });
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
  for (const modalityId of modalityPreference) {
    const decision = operation.activation
      ? activationBackedDecision(inputModeId, operation, modalityId, selection)
      : materializationOnlyDecision(inputModeId, operation, modalityId, selection);
    if (decision) return decision;
  }
  throw new Error(`No supported input modality for ${operation.transition.id} in input mode ${inputModeId}`);
}

function activationBackedDecision(
  inputModeId: string,
  operation: ActivationBackedTransitionPlanOperation,
  modalityId: string,
  selection: Required<MaterializationSelectionOptions>
): InputModalityDecision | undefined {
  const match = findInputModalityProfileWithSingleModality(operation.activation.requiredInputModalityProfiles, modalityId);
  if (!match) return undefined;
  const materialization = selectMaterialization(inputModeId, operation, match.modality, selection);
  return Object.freeze({
    inputModeId,
    inputModalityProfile: match.inputModalityProfile,
    modality: match.modality,
    ...(materialization ? { materialization } : {})
  });
}

/** Without Command activation there is no InputModalityProfile: a modality applies only through a materialization declared in it. */
function materializationOnlyDecision(
  inputModeId: string,
  operation: MaterializationOnlyTransitionPlanOperation,
  modalityId: string,
  selection: Required<MaterializationSelectionOptions>
): InputModalityDecision | undefined {
  const declared = operation.materializations.find((candidate) => candidate.modality.id === modalityId);
  if (!declared) return undefined;
  // At least one candidate is declared, so the choice is made or ambiguity is rejected; never none.
  const materialization = selectMaterialization(inputModeId, operation, declared.modality, selection)!;
  return Object.freeze({ inputModeId, modality: materialization.modality, materialization });
}

/** Choose the one declared materialization to perform; never guess among alternatives. */
export function selectMaterialization(
  inputModeId: string,
  operation: TransitionPlanOperation,
  modality: ResolvedInputModality,
  selection: Required<MaterializationSelectionOptions>
): ResolvedTransitionMaterialization | undefined {
  const candidates = (operation.materializations ?? []).filter((candidate) => candidate.modality.id === modality.id);
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1) {
    const preferred = selection.materializationPreference.find((id) => candidates.some((candidate) => candidate.id === id));
    if (preferred) return candidates.find((candidate) => candidate.id === preferred);
    throw new Error(
      `Transition ${operation.transition.id} declares ${candidates.length} TransitionMaterializations through ${modality.id} ` +
      `(${candidates.map((candidate) => candidate.id).join(", ")}); list the one to run in input mode ${inputModeId} option materializationPreference`
    );
  }
  if (modality.id === keyboardTextEntryInputModalityId || !selection.requireMaterialization) return undefined;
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
