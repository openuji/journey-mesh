import type { Immutable } from "@openuji/journey-core";
import { observedOperations, routedElsewhere } from "@openuji/journey-plugin";
import type { JourneyOutcome, JourneyPlanOperation, RunResult } from "@openuji/journey-runner";
import type { NativeAccessibilityEvidence, NativeHierarchyCheck, NativeOperationEvidence } from "./evidence.js";
import type { NativePlatform } from "./platform.js";
import { evidenceSnapshot } from "./snapshot.js";

/** How one planned operation of one execution was assessed. */
export type NativeOperationAssessment<H, M> = Readonly<{
  executionId: string; inputModeId: string; operationId: string;
  kind: JourneyPlanOperation["kind"];
  status: "checked" | "skipped" | "not-applicable" | "error";
  reason?: string; outcome?: Immutable<JourneyOutcome>;
  checks: readonly NativeHierarchyCheck[];
  observation?: NativeOperationEvidence<H, M>;
}>;

/** Every planned operation of every execution, once, with why it was or was not checked. Pure. */
export function assessNativeOperations<H, M>(
  platform: NativePlatform, evidence: readonly NativeAccessibilityEvidence<H, M>[], result: RunResult
): readonly NativeOperationAssessment<H, M>[] {
  return evidenceSnapshot(observedOperations<NativeOperationEvidence<H, M>>(evidence, result).map((target): NativeOperationAssessment<H, M> => {
    const { observed: observation, attempted, operation } = target;
    const base = { executionId: target.executionId, inputModeId: target.inputModeId, operationId: operation.id, kind: operation.kind, ...(attempted ? { outcome: attempted.outcome } : {}), checks: observation?.checks ?? [], ...(observation ? { observation } : {}) };
    if (observation?.notApplicable) return { ...base, status: "not-applicable", reason: observation.notApplicable.reason };
    if (routedElsewhere(target, platform.executorName)) return { ...base, status: "not-applicable", reason: `Operation was routed to executor ${attempted!.executor!.name}; no native hierarchy was observed.` };
    if (operation.kind === "control-flow" || observation?.stage === "control-flow-recorded") return { ...base, status: "not-applicable", reason: "Control flow has no native surface." };
    if (observation?.stage === "transition-completed") return { ...base, status: "not-applicable", reason: "No-input transition completed without a native target." };
    if (!observation) return { ...base, status: "skipped", reason: attempted?.outcome.kind === "failed" ? `Operation failed before hierarchy collection: ${attempted.outcome.error.message}` : "No native evidence was collected before execution ended." };
    if ([observation.hierarchy, observation.metrics, observation.screenshot].some((capture) => capture?.kind === "failed")) return { ...base, status: "error", reason: "Configured native evidence collection did not complete." };
    return { ...base, status: "checked" };
  }));
}

/** Strict policy examines all completed checks, including superseded observations. */
export function nativeAccessibilityFindings<H, M>(evidence: readonly NativeAccessibilityEvidence<H, M>[], runId: string): readonly NativeHierarchyCheck[] {
  return Object.freeze(evidence.flatMap((fact) => fact.kind === "operation-observed" && fact.evidence.runId === runId ? fact.evidence.checks.filter((check) => check.status === "finding") : []));
}
