import type { PlaywrightOperationObservation } from "@openuji/journey-executor-playwright/observation";
import type {
  JourneyExecutionDescriptor,
  JourneyRunError,
  StatePlanOperation,
  TransitionPlanOperation,
  ControlFlowPlanOperation
} from "@openuji/journey-runner";

import type { AxeAuditReport } from "../types.js";
import type { Immutable } from "@openuji/journey-core";

/** A file registered in the run's evidence store; `href` is relative to the run directory. */
export type AxeEvidenceRef = Readonly<{ href: string }>;

export type AxeScreenshotEvidence =
  | Readonly<{ kind: "not-requested" }>
  | Readonly<{ kind: "captured"; href: string }>
  | Readonly<{ kind: "failed"; error: JourneyRunError }>;

export type AxeAuditEvidence =
  | Readonly<{ kind: "not-requested" }>
  | Readonly<{ kind: "completed"; report: AxeAuditReport; document?: AxeEvidenceRef }>
  | Readonly<{ kind: "failed"; error: JourneyRunError }>;

type OperationIdentity = {
  runId: string;
  executionId: string;
  inputModeId: string;
};

export type AxeOperationEvidence = Immutable<OperationIdentity & (
  | {
      stage: PlaywrightOperationObservation["stage"];
      operation: StatePlanOperation | TransitionPlanOperation | ControlFlowPlanOperation;
      /** `phaseId` names the excluded phase when phase exclusion is why; a transition without Command activation has none. */
      notApplicable: { phaseId?: string; reason: string };
    }
  | { stage: "control-flow-recorded"; operation: ControlFlowPlanOperation }
  | { stage: "transition-completed"; operation: TransitionPlanOperation }
  | {
      stage: "state-asserted" | "transition-ready";
      operation: StatePlanOperation | TransitionPlanOperation;
      expectedMatchCount: number;
      screenshot: AxeScreenshotEvidence;
      audit: AxeAuditEvidence;
    }
)>;

export type AxeEvidence =
  | Immutable<{ kind: "execution-started"; execution: JourneyExecutionDescriptor }>
  | Readonly<{ kind: "operation-observed"; evidence: AxeOperationEvidence }>;

/** An observation with a page surface to audit: a State, or the Command of an activation-backed transition. */
export type PageSurfaceObservation = Extract<
  PlaywrightOperationObservation,
  { stage: "state-asserted" | "transition-ready"; locator: unknown }
>;
