import type {
  AxeJourneyItem,
  AxeJourneyOperation
} from "../types.js";
import { safeFileSegment } from "../shared/strings.js";
import { metadataForOperation } from "./operation-metadata.js";
import { immutableSnapshot } from "@openuji/journey-core";

/** The stable identity of one audited operation: audit and item IDs, grouping, and plan metadata. */
export function createAxeJourneyItem(
  inputModeId: string,
  executionId: string,
  operation: AxeJourneyOperation
): AxeJourneyItem {
  const itemId = `${inputModeId}-${String(operation.sequence).padStart(3, "0")}-${safeFileSegment(operation.id.split(":").at(-1) ?? operation.id)}`;

  return immutableSnapshot({
    auditId: itemId,
    itemId,
    groupId: `${inputModeId}:${operation.entry.id}`,
    groupLabel: `${inputModeId} ${operation.entry.label ?? operation.entry.id}`,
    metadata: metadataForOperation(inputModeId, executionId, operation)
  });
}
