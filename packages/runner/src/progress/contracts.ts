import type { JourneyPlanOperation } from "@journey-mesh/execution-model";

import type { JourneyRunError } from "../errors.js";
import type { ContinuationEvidence, ExecutionResult, JourneyInputModeAssessment } from "../results/contracts.js";

export type JourneyProgressEvent =
  | { readonly type: "run-started"; readonly runId: string; readonly planId: string; readonly inputModeCount: number; readonly operationsPerInputMode: number }
  | { readonly type: "input-modes-assessed"; readonly runId: string; readonly assessments: readonly JourneyInputModeAssessment[] }
  | { readonly type: "execution-started"; readonly runId: string; readonly executionId: string; readonly inputModeId: string }
  | { readonly type: "operation-started"; readonly executionId: string; readonly inputModeId: string; readonly operation: JourneyPlanOperation; readonly position: number; readonly total: number }
  | { readonly type: "operation-completed"; readonly executionId: string; readonly inputModeId: string; readonly operation: JourneyPlanOperation; readonly position: number; readonly total: number; readonly durationMs: number }
  | { readonly type: "operation-failed"; readonly executionId: string; readonly inputModeId: string; readonly operation: JourneyPlanOperation; readonly position: number; readonly total: number; readonly durationMs: number; readonly error: JourneyRunError } & ContinuationEvidence
  | { readonly type: "execution-completed"; readonly result: ExecutionResult; readonly durationMs: number }
  | { readonly type: "run-completed"; readonly runId: string; readonly ok: boolean; readonly durationMs: number };

export type JourneyProgressSink = {
  readonly name?: string;
  publish(event: JourneyProgressEvent): Promise<void> | void;
};
