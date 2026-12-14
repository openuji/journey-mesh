import type { ControlFlowPlanOperation, GraphVertexRef, JourneyEntryRef, LabeledRef, TransitionPlanOperation } from "@journey-mesh/execution-model";

import { invalid } from "../errors.js";
import type { ModelEntry, ModelTransition, ModelVertex } from "../graph/model.js";
import type { Id } from "../modules/core.js";

/** A record from a model table, or an invalid-document error naming what was expected. */
export function required<T>(table: ReadonlyMap<Id, T>, id: Id, what: string): T {
  const found = table.get(id);
  if (found === undefined) invalid(`Expected ${id} to be ${what}`);
  return found;
}

export const labeledRef = (item: Readonly<{ id: Id; label?: string }>): LabeledRef => ({ id: item.id, label: item.label });

const vertexTypes = { state: "State", composite: "CompositeState", exit: "JourneyExit" } as const;
export const graphVertexRef = (vertex: ModelVertex): GraphVertexRef => ({ ...labeledRef(vertex), type: vertexTypes[vertex.kind] });

export const entryRef = (entry: ModelEntry): JourneyEntryRef => ({ ...labeledRef(entry), stateId: entry.state });

/** The parts of a transition that its operation references; entry transitions supply their actual endpoints. */
export type Movement = Pick<ModelTransition, "id" | "label" | "command" | "from" | "to">;

export const transitionRef = (transition: Movement, effect: Id | undefined): TransitionPlanOperation["transition"] =>
  ({ ...labeledRef(transition), from: transition.from, to: transition.to, effectRef: effect });

export function controlFlowTransitionRef(transition: ModelTransition): ControlFlowPlanOperation["transition"] {
  if (transition.kind !== "transition") invalid(`Expected ${transition.id} to be Transition`);
  return { ...labeledRef(transition), from: transition.from, to: transition.to, fromExitRef: transition.fromExit, toEntryRef: transition.toEntry };
}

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
