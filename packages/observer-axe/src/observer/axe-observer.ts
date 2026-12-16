import { immutableSnapshot, type JourneyMeasurement } from "@journey-mesh/core";
import { observedOperations, routedElsewhere, type ObservedOperation } from "@journey-mesh/plugin";
import { errorToJourneyRunError, type RunResult } from "@journey-mesh/runner";
import { axeAuditFormat, axeExecutorName, axeObserverKind, observerName, wcag22Tags } from "../constants.js";
import type { AxeObserver, AxeObserverOptions } from "../types.js";
import { runAxeAudit } from "../audit/run-axe-audit.js";
import { axeFailureMessage, strictAxeFailureReports } from "../audit/strict-mode.js";
import { transitionAuditInapplicability } from "../journey/operation-metadata.js";
import { collectAxeEvidence } from "./collect-evidence.js";
import type { AxeEvidence, AxeOperationEvidence } from "./evidence.js";
import { AxeEvidenceJournal } from "./evidence-journal.js";
import { auditJsonFileName } from "../artifacts/file-names.js";
import { linkedAxeJournal, type AxeObserverOutput } from "../output.js";

export function axeObserver(options: AxeObserverOptions): AxeObserver {
  const config = Object.freeze({ ...options, excludedPhaseIds: Object.freeze([...(options.excludedPhaseIds ?? [])]) });
  const journal = new AxeEvidenceJournal();
  return {
    name: observerName,
    get evidence() { return journal.snapshot(); },
    onExecutionStarted({ execution }) { journal.append({ kind: "execution-started", execution }); },
    async observeOperation(observation) {
      // The same State and target were audited when the transition was ready.
      if (observation.stage === "transition-continued") return;
      observation.signal?.throwIfAborted();
      let evidence = await collectAxeEvidence(observation, config, config.auditRunner ?? runAxeAudit);
      observation.signal?.throwIfAborted();
      if ("audit" in evidence && evidence.audit.kind === "completed") {
        const { runId, executionId, inputModeId, operation } = evidence;
        try {
          const artifact = await config.artifacts.write({
            name: auditJsonFileName(evidence.audit.report.auditId),
            data: JSON.stringify(evidence.audit.report),
            contentType: "application/json",
            format: axeAuditFormat,
            scope: { runId, executionId, inputModeId, operationId: operation.id }
          });
          evidence = { ...evidence, audit: { ...evidence.audit, document: { href: artifact.href } } };
        } catch (error) {
          if (observation.signal?.aborted) throw error;
          evidence = immutableSnapshot({ ...evidence, audit: { kind: "failed", error: errorToJourneyRunError(error) } });
        }
      }
      observation.signal?.throwIfAborted();
      journal.append({ kind: "operation-observed", evidence });
    },
    output(result): AxeObserverOutput {
      const evidence = journal.snapshot();
      const tags = config.tags ?? wcag22Tags;
      const measurements = axeMeasurements(evidence, result, tags, config.excludedPhaseIds);
      const recorded = {
        reportId: config.reportId,
        createdAt: (config.now ?? (() => new Date().toISOString()))(),
        wcagTags: [...tags],
        ...(config.metadata ? { metadata: config.metadata } : {}),
        journal: linkedAxeJournal(evidence)
      };
      const errors = [
        ...axeCaptureErrors(evidence, result.runId),
        ...strictAxeFailureReports(evidence, result.runId).map((report) => ({ name: "AxeStrictError", message: axeFailureMessage(report) }))
      ];
      return immutableSnapshot({ id: config.reportId, kind: axeObserverKind, measurements, evidence: recorded, errors });
    }
  };
}

function expectsAxeAudit(item: ObservedOperation<AxeOperationEvidence>, excludedPhaseIds: readonly string[]): boolean {
  if (routedElsewhere(item, axeExecutorName)) return false;
  if (item.observed && "notApplicable" in item.observed) return false;
  const phaseId = item.operation.source?.references?.phaseId;
  if (typeof phaseId === "string" && excludedPhaseIds.includes(phaseId)) return false;
  if (item.operation.kind === "control-flow") return false;
  // Audit applicability depends only on whether the transition is interactive and declares an observable Surface.
  if (item.operation.kind === "transition") return transitionAuditInapplicability(item.operation) === undefined;
  return item.operation.target.expectedMatchCount === 1;
}

function hasCompletedAudit(item: ObservedOperation<AxeOperationEvidence>): boolean {
  return !!item.observed && "audit" in item.observed && item.observed.audit.kind === "completed";
}

function axeMeasurements(
  evidence: readonly AxeEvidence[],
  result: RunResult,
  tags: readonly string[],
  excludedPhaseIds: readonly string[]
): JourneyMeasurement[] {
  const measurements: JourneyMeasurement[] = [];
  const tagList = tags.join(",");
  const planned = observedOperations<AxeOperationEvidence>(evidence, result);
  for (const execution of result.evidence.executions) {
    const facts = evidence.filter((fact) =>
      fact.kind === "operation-observed" && fact.evidence.runId === result.runId && fact.evidence.executionId === execution.executionId);
    const reports = facts.flatMap((fact) =>
      fact.kind === "operation-observed" && "audit" in fact.evidence && fact.evidence.audit.kind === "completed" ? [fact.evidence.audit.report] : []);
    const hasCaptureFailure = facts.some((fact) =>
      fact.kind === "operation-observed" && "audit" in fact.evidence && fact.evidence.audit.kind === "failed");
    const expected = planned.filter((item) => item.executionId === execution.executionId && expectsAxeAudit(item, excludedPhaseIds));
    const allExpectedCovered = expected.every(hasCompletedAudit);
    const executionPassed = result.executions.find((item) => item.executionId === execution.executionId)?.outcome.kind === "passed";
    const complete = executionPassed && !hasCaptureFailure && allExpectedCovered;
    const scope = { runId: result.runId, executionId: execution.executionId, inputModeId: execution.inputModeId, operationIds: execution.operations.map((op) => op.operationId) };
    for (const scan of ["pageState", "matchedSurface"] as const) {
      for (const category of ["violations", "incomplete"] as const) {
        measurements.push({
          id: `axe/${scan}/${category}`,
          label: `${scan === "pageState" ? "Page" : "Scoped"} axe ${category} across scans`,
          method: `axe-rule-results/${scan}/${tagList}`,
          unit: "rule-result",
          aggregation: "sum-across-scans",
          scope,
          status: !reports.length ? "unavailable" : complete ? "available" : "partial",
          value: reports.length ? reports.reduce((sum, report) => sum + report.scans[scan][category].length, 0) : null,
          ...(!reports.length ? { reason: "No completed axe scans." } : !complete ? { reason: "Execution or axe audit capture did not complete." } : {})
        });
      }
    }
  }
  return measurements;
}

function axeCaptureErrors(evidence: readonly AxeEvidence[], runId: string): { name: string; message: string }[] {
  const errors: { name: string; message: string }[] = [];
  for (const fact of evidence) {
    if (fact.kind !== "operation-observed" || fact.evidence.runId !== runId || !("audit" in fact.evidence)) continue;
    const { operation, audit, screenshot } = fact.evidence;
    if (audit.kind === "failed") {
      errors.push({ name: "AxeCaptureError", message: `Axe audit capture failed for ${operation.id}: ${audit.error.message}` });
    }
    if (screenshot.kind === "failed") {
      errors.push({ name: "AxeCaptureError", message: `Axe screenshot capture failed for ${operation.id}: ${screenshot.error.message}` });
    }
  }
  return errors;
}
