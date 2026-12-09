// Run-side Playwright focus-restore check observer (platform-specific, model-independent).
// Claims `focusRestoreCheckKind`, requires an explicit transition target, and verifies strictly via `targetFocus`.
import { immutableSnapshot, type JourneyCheckResult, type JourneyObserverOutput } from "@openuji/journey-core";
import type { PlanCheck, TransitionPlanOperation } from "@openuji/journey-execution-model";
import type { PlaywrightExecutionObserver, PlaywrightOperationObservation } from "@openuji/journey-executor-playwright/observation";
import type { RunResult } from "@openuji/journey-runner";
import { focusRestoreCheckKind } from "./kind.js";

export const focusObserverKind = "focus-restore" as const;

export type FocusObserverOptions = Readonly<{
  /** Stable observer output ID in the run record; defaults to `"focus-restore"`. */
  id?: string;
}>;

type StateAsserted = Extract<PlaywrightOperationObservation, { stage: "state-asserted" }>;
type RecordedResult = Readonly<{ runId: string; result: JourneyCheckResult }>;

function resolveTargetTransition(
  observation: StateAsserted,
  check: PlanCheck
): TransitionPlanOperation | string {
  if (check.target === undefined) return "Focus-restore check requires an explicit target transition operation";
  const found = observation.execution.plan.operations.find((operation) => operation.id === check.target);
  if (!found) return `Target operation ${check.target} was not found in the plan`;
  if (found.kind !== "transition") return `Focus-restore check target ${found.id} must be a transition operation, not ${found.kind}`;
  return found;
}

async function verifyFocusCheck(observation: StateAsserted, check: PlanCheck): Promise<JourneyCheckResult> {
  const executionId = observation.execution.executionId;
  const target = resolveTargetTransition(observation, check);
  if (typeof target === "string") return { checkId: check.id, executionId, status: "failed", message: target };
  if (!observation.targetFocus) {
    return { checkId: check.id, executionId, status: "failed", message: "Playwright observation does not provide targetFocus identity capability" };
  }
  const reading = await observation.targetFocus(target.id);
  const label = target.transition.label ?? target.transition.id;
  if (reading.status === "focused") return { checkId: check.id, executionId, status: "passed" };
  if (reading.status === "not-focused") {
    return { checkId: check.id, executionId, status: "failed", message: `Focus did not return to the control that performed ${label}; focus is at ${reading.focused}` };
  }
  return { checkId: check.id, executionId, status: "failed", message: `Cannot verify focus return for ${label}: ${reading.reason}` };
}

/** Read-only Playwright executor observer verifying `focusRestoreCheckKind` plan checks. */
export function focusRestoreObserver(options: FocusObserverOptions = {}): PlaywrightExecutionObserver & {
  output(result: RunResult): JourneyObserverOutput;
} {
  const id = options.id ?? focusObserverKind;
  const recorded: RecordedResult[] = [];

  return {
    name: "@openuji/journey-focus/observer",
    async observeOperation(observation) {
      if (observation.stage !== "state-asserted") return;
      const checks = (observation.execution.plan.checks ?? []).filter(
        (check) => check.kind === focusRestoreCheckKind && check.at === observation.operation.id
      );
      for (const check of checks) {
        observation.signal?.throwIfAborted();
        const result = await verifyFocusCheck(observation, check);
        recorded.push(Object.freeze({ runId: observation.execution.runId, result: Object.freeze(result) }));
      }
    },
    output(result) {
      const checks = recorded.filter((entry) => entry.runId === result.runId).map((entry) => entry.result);
      return immutableSnapshot<JourneyObserverOutput>({
        id,
        kind: focusObserverKind,
        measurements: [],
        evidence: { checks },
        errors: [],
        checks
      });
    }
  };
}
