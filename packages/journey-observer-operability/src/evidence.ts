/**
 * What the operability observer records, for consumers of run records (reports, dashboards, comparisons).
 * Types and a pure guard only: this entry loads no browser runtime.
 */
import type { JourneyInputAction, JourneyObserverOutput } from "@openuji/journey-core";

export const operabilityObserverKind = "operability";
export const operabilityEvidenceFormat = "journey-mesh/operability-evidence";
/**
 * The version written today. Version 2: a decision for a transition without required InputModalityProfiles
 * records its selected materialization and omits `inputModalityProfileId`. Version 1 evidence, where every
 * decision names an InputModalityProfile, is read as it was written.
 */
export const operabilityEvidenceVersion = 2;

/**
 * The input decision for one transition of one execution: the modality the input mode selected, and either
 * the InputModalityProfile it satisfies (with optional materialization) or, when no InputModalityProfile
 * constrains selection, the declared TransitionMaterialization it ran. Steps resolve from the test record's plan.
 */
export type OperabilityDecisionRecord = Readonly<{
  runId: string;
  executionId: string;
  inputModeId: string;
  operationId: string;
  modalityId: string;
  modalityLabel?: string;
  /** Present when an InputModalityProfile constrained selection; omitted otherwise. */
  inputModalityProfileId?: string;
  /** Absent for producer text entry without focus moves or direct commands; required when `inputModalityProfileId` is absent. */
  materializationId?: string;
}>;

export type OperabilityEvidence = Readonly<{
  format: typeof operabilityEvidenceFormat;
  version: 1 | typeof operabilityEvidenceVersion;
  /** Operations owned by this observer's executor; when set, reports omit transitions of other executors. */
  operationIds?: readonly string[];
  decisions: readonly OperabilityDecisionRecord[];
  /** One entry per executor command, with its final status, in the order the commands were attempted. */
  actions: readonly JourneyInputAction[];
}>;

export type OperabilityObserverOutput = JourneyObserverOutput & Readonly<{
  kind: typeof operabilityObserverKind;
  evidence: OperabilityEvidence;
}>;

export function isOperabilityOutput(output: JourneyObserverOutput): output is OperabilityObserverOutput {
  const evidence = output.evidence as Partial<OperabilityEvidence> | undefined;
  return output.kind === operabilityObserverKind
    && evidence?.format === operabilityEvidenceFormat
    && (evidence.version === 1 || evidence.version === operabilityEvidenceVersion)
    && (evidence.operationIds === undefined || (Array.isArray(evidence.operationIds) && evidence.operationIds.every((id) => typeof id === "string")))
    && Array.isArray(evidence.decisions)
    && evidence.decisions.every((decision) => decisionNamesItsInput(decision, evidence.version!))
    && Array.isArray(evidence.actions);
}

/** Every decision names its InputModalityProfile; from version 2, one without an InputModalityProfile names its materialization instead. */
function decisionNamesItsInput(raw: unknown, version: OperabilityEvidence["version"]): boolean {
  if (typeof raw !== "object" || raw === null) return false;
  const { operationId, inputModalityProfileId, materializationId } = raw as Partial<Record<keyof OperabilityDecisionRecord, unknown>>;
  if (typeof operationId !== "string" || (materializationId !== undefined && typeof materializationId !== "string")) return false;
  if (typeof inputModalityProfileId === "string") return true;
  return version === operabilityEvidenceVersion && inputModalityProfileId === undefined && typeof materializationId === "string";
}
