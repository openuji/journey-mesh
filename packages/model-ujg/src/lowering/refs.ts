import type { GraphVertexRef, JourneyEntryRef, LabeledRef } from "@journey-mesh/execution-model";

import type { ModelEntry, ModelVertex } from "../graph/model.js";
import type { Id } from "../modules/core.js";

export const labeledRef = (item: Readonly<{ id: Id; label?: string }>): LabeledRef => ({ id: item.id, label: item.label });

const vertexTypes = { state: "State", composite: "CompositeState", exit: "JourneyExit" } as const;
export const graphVertexRef = (vertex: ModelVertex): GraphVertexRef => ({ ...labeledRef(vertex), type: vertexTypes[vertex.kind] });

export const entryRef = (entry: ModelEntry): JourneyEntryRef => ({ ...labeledRef(entry), stateId: entry.state });

/** A stable operation id: document, zero-padded sequence and the last segment of the graph node IRI. */
export function operationId(documentId: Id, sequence: number, graphNodeId: Id): string {
  return `${documentId}:operation:${String(sequence).padStart(3, "0")}:${safeIdSegment(graphNodeId)}`;
}

/** A stable plan check id: document, zero-padded sequence and the last segment of the check kind. */
export function checkId(documentId: Id, sequence: number, kind: string): string {
  return `${documentId}:check:${String(sequence).padStart(3, "0")}:${safeIdSegment(kind)}`;
}

export function safeIdSegment(value: string): string {
  return value.split(":").at(-1)?.replace(/[^a-zA-Z0-9_-]/g, "-") ?? "operation";
}
