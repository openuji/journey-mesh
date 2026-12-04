import { immutableSnapshot } from "@openuji/journey-core";
import { emptyAxeSummary, stringMetadataValue } from "@openuji/journey-observer-axe/evidence";
import {
  accessibilitySummaryFormat,
  type AxeAccessibilitySummaryEntry, type AxeAccessibilitySummaryInputMode, type AxeAccessibilitySummaryReport, type AxePathAuditItem, type AxePathAuditReport
} from "./types.js";

export function inputModeIdForItem(item: AxePathAuditItem): string {
  return stringMetadataValue(item.metadata, "inputModeId") ?? item.groupId?.split(":")[0] ?? "unspecified";
}

/** Counts per state and transition; `aggregateJsonHref` names the path report document next to it. */
export function buildAxeAccessibilitySummaryReport(input: { pathReport: AxePathAuditReport; aggregateJsonHref: string; generatedAt?: string }): AxeAccessibilitySummaryReport {
  const inputModes = groupByInputMode(input.pathReport);
  const inputModeIds = Object.keys(inputModes);
  const reportMode = inputModeIds.length > 1 ? "multi-input-mode" : inputModeIds[0] ?? "unspecified";
  const source = {
    reportId: input.pathReport.reportId, reportMode, reportCreatedAt: input.pathReport.createdAt,
    aggregateJsonHref: input.aggregateJsonHref, summary: input.pathReport.summary
  };
  const generatedAt = input.generatedAt ?? input.pathReport.createdAt;
  if (inputModeIds.length <= 1) {
    const inputMode = inputModes[inputModeIds[0] ?? ""] ?? emptyInputMode();
    return immutableSnapshot({ format: accessibilitySummaryFormat, generatedAt, source, states: inputMode.states, transitions: inputMode.transitions });
  }
  return immutableSnapshot({ format: accessibilitySummaryFormat, generatedAt, source, inputModes });
}

function groupByInputMode(report: AxePathAuditReport): Record<string, AxeAccessibilitySummaryInputMode> {
  return report.items.reduce<Record<string, AxeAccessibilitySummaryInputMode>>((inputModes, item) => {
    const target = entryTarget(item);
    if (!target) return inputModes;
    const inputModeId = inputModeIdForItem(item);
    const inputMode = inputModes[inputModeId] ?? emptyInputMode();
    const entry = summaryEntry(item, target.id);
    return {
      ...inputModes,
      [inputModeId]: target.kind === "state"
        ? { ...inputMode, states: addEntry(inputMode.states, entry) }
        : { ...inputMode, transitions: addEntry(inputMode.transitions, entry) }
    };
  }, {});
}

const emptyInputMode = (): AxeAccessibilitySummaryInputMode => ({ states: {}, transitions: {} });

function entryTarget(item: AxePathAuditItem): { kind: "state" | "transition"; id: string } | undefined {
  const stateId = stringMetadataValue(item.metadata, "stateId");
  if (stateId) return { kind: "state", id: stringMetadataValue(item.metadata, "operationId")! };
  const transitionId = stringMetadataValue(item.metadata, "transitionId");
  if (!transitionId || stringMetadataValue(item.metadata, "kind") === "control-flow") return undefined;
  return { kind: "transition", id: stringMetadataValue(item.metadata, "operationId")! };
}

function summaryEntry(item: AxePathAuditItem, id: string): AxeAccessibilitySummaryEntry {
  return {
    id, itemId: item.itemId, auditId: item.auditId ?? null, status: item.status,
    summary: item.summary ?? emptyAxeSummary(),
    metrics: {
      pageState: item.scanSummaries?.["page-state"] ?? emptyAxeSummary(),
      matchedSurface: item.scanSummaries?.["matched-surface"] ?? emptyAxeSummary()
    },
    ...(item.sourceScreenshotHref ? { sourceScreenshotHref: item.sourceScreenshotHref } : {}),
    ...(item.reason ? { reason: item.reason } : {})
  };
}

function addEntry(entries: Record<string, AxeAccessibilitySummaryEntry>, entry: AxeAccessibilitySummaryEntry): Record<string, AxeAccessibilitySummaryEntry> {
  const existing = entries[entry.id];
  return { ...entries, [entry.id]: existing ? { ...existing, additionalItems: [...(existing.additionalItems ?? []), entry] } : entry };
}
