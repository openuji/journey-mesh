import {
  keyboardInputModalityId,
  keyboardTextEntryInputModalityId,
  pointerInputModalityId,
  type InputModalityDecision,
  type ResolvedInputModality,
  type ResolvedInputModalityProfile,
  type ResolvedTransitionMaterialization,
  type TransitionPlanOperation
} from "@openuji/journey-execution-model";
import type { JourneyExecutionContext, JourneyInputMode } from "@openuji/journey-runner";

export type JourneyPolicyScope = Pick<JourneyInputMode, "appliesTo">;

/** How a policy chooses among declared TransitionMaterializations. */
export type MaterializationSelectionOptions = {
  /**
   * Materialization IRIs to run when a transition declares several through the selected
   * modality. The first listed candidate wins; source order never decides.
   */
  materializationPreference?: readonly string[];
  /**
   * When true (the default), a transition without a materialization through the selected
   * modality is rejected. Producer text entry is exempt: it types at the current focus, and its
   * materialization only declares the focus moves that reach the field.
   */
  requireMaterialization?: boolean;
};

export type ModalityPreferencePolicyOptions = JourneyPolicyScope & MaterializationSelectionOptions & {
  id: string;
  label?: string;
  modalityPreference: readonly string[];
};

/** Select model-defined modalities and declared materializations without translating them into runtime commands. */
export function modalityPreferencePolicy(options: ModalityPreferencePolicyOptions): JourneyInputMode {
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

export function defaultPolicy(scope: JourneyPolicyScope & MaterializationSelectionOptions = {}): JourneyInputMode {
  return modalityPreferencePolicy({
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

export function keyboardOnlyPolicy(scope: JourneyPolicyScope & MaterializationSelectionOptions = {}): JourneyInputMode {
  return modalityPreferencePolicy({
    ...scope,
    id: "keyboard-only",
    label: "Keyboard only",
    modalityPreference: [
      keyboardTextEntryInputModalityId,
      keyboardInputModalityId
    ]
  });
}

/** Choose a policy for each touchpoint while retaining one complete journey execution. */
export function touchpointPolicy(options: {
  id: string;
  label?: string;
  policies: Readonly<Record<string, JourneyInputMode>>;
}): JourneyInputMode {
  const policies = Object.freeze({ ...options.policies });
  const childContext = (context: JourneyExecutionContext, policy: JourneyInputMode) => ({ ...context, inputMode: policy });
  return Object.freeze({
    id: options.id,
    ...(options.label ? { label: options.label } : {}),
    async appliesTo(operation, context) {
      const policy = policies[operation.touchpointId];
      if (!policy) return false;
      return await policy.appliesTo?.(operation, childContext(context, policy)) ?? true;
    },
    async selectInputModality(operation, context) {
      const policy = policies[operation.touchpointId];
      if (!policy) throw new Error(`No policy for touchpoint ${operation.touchpointId}`);
      if (!policy.selectInputModality) {
        throw new Error(`Policy ${policy.id} has no input modality selector for transition ${operation.transition.id}`);
      }
      const decision = await policy.selectInputModality(operation, childContext(context, policy));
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
    const match = findInputModalityProfileWithSingleModality(operation.activation.requiredInputModalityProfiles, modalityId);
    if (!match) continue;
    const materialization = selectMaterialization(inputModeId, operation, match.modality, selection);
    return Object.freeze({
      inputModeId,
      inputModalityProfile: match.inputModalityProfile,
      modality: match.modality,
      ...(materialization ? { materialization } : {})
    });
  }
  throw new Error(`No supported input modality for ${operation.transition.id} in input mode ${inputModeId}`);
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
