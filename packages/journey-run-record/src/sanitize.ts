import { jsonSnapshot } from "@openuji/journey-core";
import type { JourneyRunError, RunResult } from "@openuji/journey-runner";
import type { SuiteRun, TestRecord } from "./types.js";

/** Strip stack traces from persisted run-record errors so local paths never leak onto disk. */
export function sanitizeRunError(error: JourneyRunError): JourneyRunError {
  return Object.freeze({ name: error.name, message: error.message });
}

function sanitizeOutcome<T extends { readonly kind: "passed" } | { readonly kind: "failed"; readonly error: JourneyRunError }>(outcome: T): T {
  return outcome.kind === "passed" ? outcome : Object.freeze({ kind: "failed", error: sanitizeRunError(outcome.error) }) as T;
}

function sanitizeResult(result: RunResult): RunResult {
  return {
    ...result,
    resourceDisposition: result.resourceDisposition.kind === "released"
      ? result.resourceDisposition
      : { kind: "unknown", errors: result.resourceDisposition.errors.map(sanitizeRunError) },
    assessments: result.assessments.map((assessment) =>
      assessment.kind === "failed" ? { ...assessment, error: sanitizeRunError(assessment.error) } : assessment
    ),
    executions: result.executions.map((execution) => ({ ...execution, outcome: sanitizeOutcome(execution.outcome) })),
    evidence: {
      executions: result.evidence.executions.map((execution) => ({
        ...execution,
        operations: execution.operations.map((operation) => ({ ...operation, outcome: sanitizeOutcome(operation.outcome) }))
      }))
    },
    errors: result.errors.map(sanitizeRunError),
    ...(result.observerErrors !== undefined ? { observerErrors: result.observerErrors.map(sanitizeRunError) } : {})
  };
}

function sanitizeTestRecord(test: TestRecord): TestRecord {
  return {
    ...test,
    result: sanitizeResult(test.result),
    observerErrors: test.observerErrors.map(sanitizeRunError)
  };
}

/** Strip error stack traces and enforce strict JSON serialization before publishing a SuiteRun. */
export function sanitizeSuiteRun(run: SuiteRun): SuiteRun {
  return jsonSnapshot({
    ...run,
    errors: run.errors.map(sanitizeRunError),
    tests: run.tests.map(sanitizeTestRecord)
  }, "run") as SuiteRun;
}
