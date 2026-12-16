import type { JourneyOperationSource, JourneyPlanOperationKind, JourneyPlanSource } from "@journey-mesh/execution-model";

import type { JourneyRunError } from "../errors.js";
import type { JourneyComponentDescriptor, JourneyInputModeDescriptor } from "../observers/contracts.js";

export type JourneyOutcome =
  | Readonly<{ kind: "passed" }>
  | Readonly<{ kind: "failed"; error: JourneyRunError }>;

/** Applicability is assessed before execution and never becomes an execution outcome. */
export type JourneyInputModeAssessment =
  | Readonly<{ kind: "applicable"; inputMode: JourneyInputModeDescriptor }>
  | Readonly<{ kind: "not-applicable"; inputMode: JourneyInputModeDescriptor; reason: string }>
  | Readonly<{ kind: "failed"; inputMode: JourneyInputModeDescriptor; error: JourneyRunError }>;

export type ExecutionResult = Readonly<{
  executionId: string;
  inputModeId: string;
  outcome: JourneyOutcome;
}>;

export type JourneyOperationEvidence = Readonly<{
  operationId: string;
  operationKind: JourneyPlanOperationKind;
  source?: JourneyOperationSource;
  executor?: JourneyComponentDescriptor;
  outcome: JourneyOutcome;
}> & ContinuationEvidence;

/** What followed a failed transition that had fallbacks. The outcome stays failed. */
export type ContinuationEvidence = Readonly<{
  /** The fallback the journey went on with. */
  continuedWith?: string;
  /** Why the journey did not go on. */
  notContinued?: string;
}>;

export type JourneyExecutionEvidence = Readonly<{
  executionId: string;
  inputModeId: string;
  operations: readonly JourneyOperationEvidence[];
}>;

/** Cleanup succeeded with no known abandoned resource-producing or unsafe observer work.
 * Unknown disposal never authorizes reuse, even if a late acquisition subsequently compensates.
 */
export type ResourceDisposition =
  | Readonly<{ kind: "released" }>
  | Readonly<{ kind: "unknown"; errors: readonly JourneyRunError[] }>;

/** Immutable report snapshot; ok and errors are derived by the result builder. */
export type RunResult = Readonly<{
  /** Released also covers executions that acquired no resources. */
  resourceDisposition: ResourceDisposition;
  ok: boolean;
  runId: string;
  plan: Readonly<{ id: string; source?: JourneyPlanSource }>;
  assessments: readonly JourneyInputModeAssessment[];
  executions: readonly ExecutionResult[];
  evidence: Readonly<{ executions: readonly JourneyExecutionEvidence[] }>;
  errors: readonly JourneyRunError[];
  /** Isolated observer hook failures and timeouts; never alter functional execution outcomes. */
  observerErrors?: readonly JourneyRunError[];
}>;
