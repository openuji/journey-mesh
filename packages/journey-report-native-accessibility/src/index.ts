/**
 * Report interpretation shared by the native accessibility observers: turns a recorded hierarchy journal into
 * an evidence report and journey-map node metrics. Reads the run record only; no device runtime.
 */
import { immutableSnapshot } from "@openuji/journey-core";
import {
  assessNativeOperations, evidenceSnapshot, isNativeAccessibilityOutput, nativeAccessibilityKind,
  type NativeAccessibilityEvidence, type NativeOperationAssessment, type NativePlatform
} from "@openuji/journey-observer-native-accessibility/evidence";
import { noOptions } from "@openuji/journey-plugin";
import { defineInterpreter, type InterpreterDefinition, type NodeSummary } from "@openuji/journey-reporter/interpreter";
import type { RunResult } from "@openuji/journey-runner";

/** `A` is the platform's operation assessment. Hrefs in `observation` (hierarchy XML, screenshots) are relative to the run directory. */
export type NativeAccessibilityReport<Id extends string, A> = Readonly<{
  format: `journey-mesh/${Id}-accessibility`;
  reportId: string; createdAt: string; runId: string; planId: string;
  strict: boolean;
  limits: readonly string[];
  summary: Readonly<{ executionCount: number; notApplicableInputModeCount: number; checked: number; skipped: number; notApplicable: number; errors: number; findings: number; unassessed: number }>;
  items: readonly A[];
}>;

type NativeReportInput<H, M> = Readonly<{
  reportId: string; createdAt: string; result: RunResult; evidence: readonly NativeAccessibilityEvidence<H, M>[]; strict: boolean;
}>;

function buildNativeAccessibilityReport<Id extends string, H, M>(
  platform: NativePlatform<Id>, limits: readonly string[], input: NativeReportInput<H, M>
): NativeAccessibilityReport<Id, NativeOperationAssessment<H, M>> {
  const items = assessNativeOperations(platform, input.evidence, input.result);
  const checks = items.flatMap((item) => item.checks);
  return evidenceSnapshot<NativeAccessibilityReport<Id, NativeOperationAssessment<H, M>>>({
    format: `journey-mesh/${nativeAccessibilityKind(platform)}`, reportId: input.reportId, createdAt: input.createdAt, runId: input.result.runId, planId: input.result.plan.id,
    strict: input.strict, limits,
    summary: {
      executionCount: input.result.executions.length,
      notApplicableInputModeCount: input.result.assessments.filter((assessment) => assessment.kind === "not-applicable").length,
      checked: items.filter((item) => item.status === "checked").length,
      skipped: items.filter((item) => item.status === "skipped").length,
      notApplicable: items.filter((item) => item.status === "not-applicable").length,
      errors: items.filter((item) => item.status === "error").length,
      findings: checks.filter((check) => check.status === "finding").length,
      unassessed: checks.filter((check) => check.status === "unassessed").length
    },
    items
  });
}

/** Journey-map node metrics: hierarchy findings and passed checks, `skipped` when collection did not complete. */
function nativeNodeSummaries(report: NativeAccessibilityReport<string, NativeOperationAssessment<unknown, unknown>>): readonly NodeSummary[] {
  return immutableSnapshot(report.items.flatMap((item): NodeSummary[] => {
    const node = { executionId: item.executionId, operationId: item.operationId };
    if (item.status === "checked") return [{ ...node, metrics: { kind: "native", findings: item.checks.filter((check) => check.status === "finding").length, passes: item.checks.filter((check) => check.status === "passed").length } }];
    if (item.status === "skipped" || item.status === "error") return [{ ...node, metrics: { kind: "skipped", ...(item.reason ? { reason: item.reason } : {}) } }];
    return [];
  }));
}

/** The report interpreter of one native platform's accessibility observer; `limits` state what the heuristics cannot establish. */
export function nativeAccessibilityInterpreter(platform: NativePlatform, limits: readonly string[]): InterpreterDefinition<void> {
  const kind = nativeAccessibilityKind(platform);
  return defineInterpreter({
    kind,
    parse: (options) => noOptions(options),
    interpret({ test, output }) {
      if (!isNativeAccessibilityOutput(platform, output)) throw new Error(`Observer ${output.id} has no recorded ${platform.label} journal`);
      const { reportId, createdAt, strict, journal } = output.evidence;
      const report = buildNativeAccessibilityReport(platform, limits, { reportId, createdAt, strict, result: test.result, evidence: journal });
      return { nodes: nativeNodeSummaries(report), data: [{ name: `${kind}.json`, format: report.format, label: `${platform.label} accessibility report`, value: report }] };
    }
  });
}
