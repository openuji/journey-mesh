import type { JourneyPlan } from "@openuji/journey-execution-model";

import type { JourneyRunError } from "../errors.js";
import type {
  ExecutionResult,
  JourneyExecutionEvidence,
  JourneyInputModeAssessment,
  ResourceDisposition,
  RunResult
} from "./contracts.js";
import { executionPassed } from "./outcomes.js";

function unconfirmedDisposalErrors(
  resourceDisposition: ResourceDisposition,
  baseErrors: readonly JourneyRunError[]
): readonly JourneyRunError[] {
  if (resourceDisposition.kind !== "unknown") return [];
  if (baseErrors.some((error) => error.name !== "CleanupQuarantineError")) return [];
  return resourceDisposition.errors.length
    ? resourceDisposition.errors
    : [{ name: "UnconfirmedDisposalError", message: "Resource disposal is unknown" }];
}

/**
 * The single execution verdict: no error, confirmed resource disposal, and at least one execution, each passed.
 * `buildResult` derives `ok` with it, and the run-record reader re-derives it from what was persisted.
 */
export function runResultPassed(result: Pick<RunResult, "errors" | "resourceDisposition" | "executions">): boolean {
  return result.errors.length === 0
    && result.resourceDisposition.kind === "released"
    && result.executions.length > 0
    && result.executions.every(executionPassed);
}

/** Derive diagnostics and pass/fail once from immutable assessment and execution values. */
export function buildResult(input: {
  runErrors: readonly JourneyRunError[];
  observerErrors?: readonly JourneyRunError[];
  assessments: readonly JourneyInputModeAssessment[];
  evidenceExecutions: readonly JourneyExecutionEvidence[];
  executions: readonly ExecutionResult[];
  plan: JourneyPlan;
  runId: string;
  resourceDisposition: ResourceDisposition;
}): RunResult {
  const { runErrors, observerErrors = [], assessments, evidenceExecutions, executions, plan, runId } = input;
  const noApplicableInputModes = assessments.length > 0 &&
    assessments.every((assessment) => assessment.kind === "not-applicable");
  const baseErrors = [
    ...runErrors,
    ...assessments.flatMap((assessment) => assessment.kind === "failed" ? [assessment.error] : []),
    ...executions.flatMap((execution) => execution.outcome.kind === "failed" ? [execution.outcome.error] : []),
    ...(noApplicableInputModes ? [{
      name: "NoApplicableInputModeExecutionsError",
      message: "No applicable input mode executions"
    }] : [])
  ];
  const errors = Object.freeze([
    ...unconfirmedDisposalErrors(input.resourceDisposition, baseErrors),
    ...baseErrors
  ].map((error) => Object.freeze({ ...error })));
  const frozenObserverErrors = Object.freeze(observerErrors.map((error) => Object.freeze({ ...error })));

  return Object.freeze({
    resourceDisposition: input.resourceDisposition,
    ok: runResultPassed({ errors, resourceDisposition: input.resourceDisposition, executions }),
    runId,
    plan: planSnapshot(plan),
    assessments: Object.freeze([...assessments]),
    executions: Object.freeze([...executions]),
    evidence: Object.freeze({ executions: Object.freeze([...evidenceExecutions]) }),
    errors,
    observerErrors: frozenObserverErrors
  });
}

function planSnapshot(plan: JourneyPlan): RunResult["plan"] {
  if (!plan.source) return Object.freeze({ id: plan.id });
  const source = plan.source;
  return Object.freeze({
    id: plan.id,
    source: Object.freeze({
      model: source.model,
      ...(source.documentId !== undefined ? { documentId: source.documentId } : {}),
      ...(source.references ? {
        references: Object.freeze(Object.fromEntries(Object.entries(source.references).map(([key, value]) => [
          key, typeof value === "string" ? value : Object.freeze([...value])
        ])))
      } : {})
    })
  });
}
