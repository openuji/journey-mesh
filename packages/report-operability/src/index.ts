/**
 * Report interpreter for the operability observer: joins each transition's input decision and
 * recorded commands with the declared materialization steps of the plan and the operation outcomes.
 * Reads the run record only; no browser runtime.
 */
import { immutableSnapshot, type JourneyInputAction } from "@journey-mesh/core";
import type {
  JourneyPlanOperation,
  ResolvedAccessibleLocator,
  ResolvedMaterializationStep,
  ResolvedTransitionMaterialization,
  TransitionPlanOperation
} from "@journey-mesh/execution-model";
import { noOptions } from "@journey-mesh/plugin";
import { defineInterpreter } from "@journey-mesh/reporter/interpreter";
import type { TestRecord } from "@journey-mesh/run-record";
import {
  isOperabilityOutput,
  operabilityObserverKind,
  type OperabilityDecisionRecord,
  type OperabilityEvidence
} from "@journey-mesh/observer-operability/evidence";

export const operabilityReportFormat = "journey-mesh/operability";
export const operabilityReportName = "operability.json";
export const operabilityReportLabel = "Input steps";

export type OperabilityStepStatus = "completed" | "failed" | "attempted" | "not-performed";

export type OperabilityLocatorSummary = Readonly<{ id: string; role?: string; name?: string }>;

/** One declared step, or one command without a declared step (such as typing), and what happened to it. */
export type OperabilityStepReport = Readonly<{
  position: number;
  stepId?: string;
  label?: string;
  /** `move`, `activation` or `shortcut` for declared steps; the executor command otherwise, such as `text-entry`. */
  kind: string;
  moveKindId?: string;
  locator?: OperabilityLocatorSummary;
  /** The concrete key or pointer action the executor used. */
  gesture?: string;
  status: OperabilityStepStatus;
  error?: string;
}>;

export type OperabilityInput = Readonly<{
  modalityId: string;
  modalityLabel?: string;
  /** Absent when the transition declares no required InputModalityProfiles and is performed through `materialization`. */
  inputModalityProfileId?: string;
  materialization?: Readonly<{ id: string; label?: string }>;
}>;

export type OperabilityTransitionReport = Readonly<{
  operationId: string;
  sequence: number;
  transitionId: string;
  label: string;
  segment?: string;
  phaseId?: string;
  outcome: "passed" | "failed" | "not-executed";
  error?: string;
  /** Absent when the transition declares no input or was not reached. */
  input?: OperabilityInput;
  steps: readonly OperabilityStepReport[];
  /** The ways tried after the selected one failed. They never change the outcome. */
  fallbacks?: readonly Readonly<{ input: OperabilityInput; steps: readonly OperabilityStepReport[] }>[];
  /** The materialization the journey went on with, or why it did not go on. */
  continuedWith?: string;
  notContinued?: string;
}>;

export type OperabilityExecutionReport = Readonly<{
  executionId: string;
  inputModeId: string;
  transitions: readonly OperabilityTransitionReport[];
}>;

export type OperabilityReport = Readonly<{
  format: typeof operabilityReportFormat;
  observerId: string;
  runId: string;
  planId: string;
  /** Transitions in these phases are left out, as in the rest of the report. */
  excludedPhaseIds: readonly string[];
  summary: Readonly<{ transitions: number; materialized: number; steps: number; failedSteps: number }>;
  executions: readonly OperabilityExecutionReport[];
}>;

/** The input a decision records: its modality, its InputModalityProfile when it names one, and the materialization it ran. */
function operabilityInput(decision: OperabilityDecisionRecord, materialization: Readonly<{ label?: string }> | undefined): OperabilityInput {
  return {
    modalityId: decision.modalityId,
    ...(decision.modalityLabel ? { modalityLabel: decision.modalityLabel } : {}),
    ...(decision.inputModalityProfileId ? { inputModalityProfileId: decision.inputModalityProfileId } : {}),
    ...(decision.materializationId ? {
      materialization: { id: decision.materializationId, ...(materialization?.label ? { label: materialization.label } : {}) }
    } : {})
  };
}
/** The steps one decision declares and what happened to them, then the commands it performed without a declared step. */
function attemptSteps(materialization: ResolvedTransitionMaterialization | undefined, actions: readonly JourneyInputAction[]): readonly OperabilityStepReport[] {
  const declared = materialization?.steps ?? [];
  const steps: OperabilityStepReport[] = declared.map((step, index) => {
    const action = actions.filter((item) => item.stepId === step.id).at(-1);
    return {
      ...declaredStep(step, index + 1),
      ...(action?.gesture ? { gesture: action.gesture } : {}),
      status: action?.status ?? "not-performed",
      ...(action?.error ? { error: action.error.message } : {})
    };
  });
  const undeclared = actions.filter((item) => !item.stepId || !declared.some((step) => step.id === item.stepId));
  return [...steps, ...undeclared.map((action, index): OperabilityStepReport => ({
    position: steps.length + index + 1,
    ...(action.stepId ? { stepId: action.stepId } : {}),
    kind: action.command,
    ...(action.gesture ? { gesture: action.gesture } : {}),
    status: action.status,
    ...(action.error ? { error: action.error.message } : {})
  }))];
}

/** The selected way first, then the fallbacks in the order they were tried. */
function attemptsOf(
  operation: TransitionPlanOperation, decisions: readonly OperabilityDecisionRecord[], actions: readonly JourneyInputAction[]
): Pick<OperabilityTransitionReport, "input" | "steps" | "fallbacks"> {
  const [selected, ...continued] = decisions;
  const interaction = operation.interaction.kind === "input" ? operation.interaction : undefined;
  const declared = [...interaction?.materializations ?? [], ...interaction?.fallbacks ?? []];
  const attempt = (decision: OperabilityDecisionRecord, performed: readonly JourneyInputAction[]) => {
    const materialization = declared.find((item) => item.id === decision.materializationId);
    return { input: operabilityInput(decision, materialization), steps: attemptSteps(materialization, performed) };
  };
  const fallbackIds = new Set(continued.map(({ materializationId }) => materializationId));
  const fallbacks = continued.map((decision) => attempt(decision, actions.filter((item) => item.materializationId === decision.materializationId)));
  return {
    ...(selected ? attempt(selected, actions.filter((item) => !item.materializationId || !fallbackIds.has(item.materializationId))) : { steps: attemptSteps(undefined, actions) }),
    ...(fallbacks.length ? { fallbacks } : {})
  };
}

export function buildOperabilityReport(input: Readonly<{
  observerId: string;
  test: Pick<TestRecord, "plan" | "result">;
  evidence: OperabilityEvidence;
  excludedPhaseIds: readonly string[];
}>): OperabilityReport {
  const { test, evidence, excludedPhaseIds } = input;
  const owned = evidence.operationIds ? new Set(evidence.operationIds) : undefined;
  const transitions = test.plan.operations.filter((operation): operation is TransitionPlanOperation =>
    operation.kind === "transition"
    && (!owned || owned.has(operation.id))
    && !excludedPhaseIds.includes(phaseOf(operation) ?? ""));
  const executions = test.result.executions.map((execution): OperabilityExecutionReport => {
    const outcomes = test.result.evidence.executions.find((item) => item.executionId === execution.executionId)?.operations ?? [];
    return {
      executionId: execution.executionId,
      inputModeId: execution.inputModeId,
      transitions: transitions.map((operation): OperabilityTransitionReport => {
        const recorded = outcomes.find((item) => item.operationId === operation.id);
        const own = (item: Readonly<{ executionId: string; operationId: string }>) => item.executionId === execution.executionId && item.operationId === operation.id;
        const phaseId = phaseOf(operation);
        return {
          operationId: operation.id,
          sequence: operation.sequence,
          transitionId: operation.transition.id,
          label: operation.transition.label ?? operation.transition.id,
          ...(operation.segment ? { segment: operation.segment } : {}),
          ...(phaseId ? { phaseId } : {}),
          outcome: recorded ? recorded.outcome.kind : "not-executed",
          ...(recorded?.outcome.kind === "failed" ? { error: recorded.outcome.error.message } : {}),
          ...(recorded?.continuedWith ? { continuedWith: recorded.continuedWith } : {}),
          ...(recorded?.notContinued ? { notContinued: recorded.notContinued } : {}),
          ...attemptsOf(operation, evidence.decisions.filter(own), evidence.actions.filter(own))
        };
      })
    };
  });
  const all = executions.flatMap((execution) => execution.transitions);
  const steps = all.flatMap((transition) => transition.steps);
  return immutableSnapshot({
    format: operabilityReportFormat,
    observerId: input.observerId,
    runId: test.result.runId,
    planId: test.plan.id,
    excludedPhaseIds: [...excludedPhaseIds],
    summary: {
      transitions: all.length,
      materialized: all.filter((transition) => transition.input?.materialization).length,
      steps: steps.length,
      failedSteps: steps.filter((step) => step.status === "failed").length
    },
    executions
  });
}

function declaredStep(step: ResolvedMaterializationStep, position: number): Omit<OperabilityStepReport, "status"> {
  return {
    position,
    stepId: step.id,
    ...(step.label ? { label: step.label } : {}),
    kind: step.kind,
    ...(step.moveKind ? { moveKindId: step.moveKind.id } : {}),
    ...(step.locator ? { locator: locatorSummary(step.locator) } : {})
  };
}

function locatorSummary(locator: ResolvedAccessibleLocator): OperabilityLocatorSummary {
  return {
    id: locator.id,
    ...(locator.role ? { role: locator.role } : {}),
    ...(locator.accessibleName ? { name: locator.accessibleName } : {})
  };
}

function phaseOf(operation: JourneyPlanOperation): string | undefined {
  const phaseId = operation.source?.references?.phaseId;
  return typeof phaseId === "string" ? phaseId : undefined;
}

export const journeyMeshInterpreter = defineInterpreter({
  kind: operabilityObserverKind,
  parse: (options) => noOptions(options),
  interpret({ test, output, excludedPhaseIds }) {
    if (!isOperabilityOutput(output)) throw new Error(`Observer ${output.id} has no recorded operability evidence`);
    const report = buildOperabilityReport({ observerId: output.id, test, evidence: output.evidence, excludedPhaseIds });
    return { data: [{ name: operabilityReportName, format: operabilityReportFormat, label: operabilityReportLabel, value: report }] };
  }
});
