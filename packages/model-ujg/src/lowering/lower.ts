// Turns one resolved instruction into an execution operation. Lowering chooses nothing: the instruction says which
// State to observe or which transition to perform, and lowering only looks up what the plan needs to do it.
import type {
  ControlFlowPlanOperation,
  JourneyPlanOperation,
  JourneySourceReferences,
  ResolvedTransitionMaterialization,
  StatePlanOperation,
  TransitionInteraction,
  TransitionPlanOperation
} from "@journey-mesh/execution-model";

import { invalid, unsupported } from "../errors.js";
import type { Instruction } from "../instruction.js";
import type { ModelTransition, ModelVertex } from "../graph/model.js";
import type { UjgModel } from "../model/model.js";
import type { Id } from "../modules/core.js";
import { controlFlowTransitionRef, entryRef, graphVertexRef, labeledRef, operationId, required, transitionRef, type Movement } from "./refs.js";
import { resolveTransitionEffects } from "./resolvers/effect.js";
import { resolveCommandObservation, resolveStateObservationTarget, stateObservationProblem, surfaceRef } from "./resolvers/observability.js";
import { entryBindingFor, resolveMaterializations } from "./resolvers/operability.js";

export type LowerInstruction = Instruction;

export type LowerContext = Readonly<{
  sequence: number;
  actorId: Id;
  touchpointId: Id;
  /** The JourneyEntry whose context the operation runs in. */
  entry: Id;
  /** Provenance for the operation; `graphNodeId` is added from the instruction. */
  references: JourneySourceReferences;
  /** Where the operation sits in a walk (Step, occurrence, checkpoint), named when a required observation is missing. */
  where?: string;
}>;

const graphNodeOf = (instruction: LowerInstruction) => instruction.kind === "state" ? instruction.vertex : instruction.transition;

export function lowerStep(model: UjgModel, instruction: LowerInstruction, context: LowerContext): JourneyPlanOperation {
  const graphNodeId = graphNodeOf(instruction);
  const entryBinding = entryBindingFor(model, context.entry);
  const base = {
    id: operationId(model.documentId, context.sequence, graphNodeId), sequence: context.sequence,
    actorId: context.actorId, touchpointId: context.touchpointId,
    entry: entryRef(required(model.graph.entries, context.entry, "JourneyEntry")),
    source: { references: { ...context.references, graphNodeId } },
    ...(entryBinding ? { entryBinding } : {})
  };
  if (instruction.kind === "state") return lowerState(model, instruction.vertex, base, context.where);
  if (instruction.kind === "transition") return lowerTransition(model, instruction, base);
  if (instruction.kind === "entry-transition") return lowerEntryTransition(model, instruction, base);
  return lowerControlFlow(model, instruction, base);
}

type Base = Omit<StatePlanOperation, "kind" | "state" | "surface" | "target">;

function lowerState(model: UjgModel, vertex: Id, base: Base, where: string | undefined): StatePlanOperation {
  const state = required(model.graph.vertices, vertex, "State");
  const problem = state.kind === "state" ? stateObservationProblem(model, vertex) : undefined;
  if (problem !== undefined) unsupported(where === undefined ? problem : `${where}: ${problem}`);
  return { ...base, kind: "state", state: labeledRef(state), surface: surfaceRef(model, vertex), target: resolveStateObservationTarget(model, vertex) };
}

function lowerTransition(model: UjgModel, instruction: Extract<LowerInstruction, { kind: "transition" }>, base: Base): TransitionPlanOperation {
  const transition = required(model.graph.transitions, instruction.transition, "Transition");
  if (transition.kind === "adjacent") return lowerAdjacentTransition(model, transition, instruction, base);
  if (instruction.direction !== undefined || instruction.sourceStates !== undefined) {
    invalid(`${transition.id}: Transition instruction cannot specify adjacency direction or sourceStates`);
  }
  if (transition.command === undefined) {
    unsupported(`${transition.id}: this lowering subset requires a Command Surface`);
  }
  const from = required(model.graph.vertices, transition.from, "State");
  if (from.kind !== "state") invalid(`Expected ${transition.from} to be State`);
  return lowerMovement(model, transition, from, resolveMaterializations(model, transition.id), base);
}

function lowerAdjacentTransition(
  model: UjgModel,
  transition: ModelTransition,
  instruction: Extract<LowerInstruction, { kind: "transition" }>,
  base: Base
): TransitionPlanOperation {
  const { direction, sourceStates } = instruction;
  if (direction !== "operability:forward" && direction !== "operability:backward") {
    invalid(`${transition.id}: AdjacentTransition instruction requires direction operability:forward or operability:backward`);
  }
  const [fromId, toId] = direction === "operability:forward" ? [transition.from, transition.to] : [transition.to, transition.from];
  const from = required(model.graph.vertices, fromId, "State or CompositeState");
  if (from.kind !== "state" && from.kind !== "composite") invalid(`Expected ${fromId} to be State or CompositeState`);
  if (from.kind === "composite" && sourceStates === undefined) {
    invalid(`${transition.id}: AdjacentTransition leaving CompositeState ${fromId} requires active sourceStates`);
  }
  const materializations = resolveMaterializations(model, transition.id, { direction, sourceStates });
  if (!materializations.length) {
    unsupported(`AdjacentTransition ${transition.id} (${direction}) has no applicable TransitionMaterialization`);
  }
  return lowerMovement(model, { id: transition.id, label: transition.label, from: fromId, to: toId }, from, materializations, base);
}

/**
 * An entry transition (CompositionTransition, InvokingTransition, or OutgoingTransition) performed from its actual source State,
 * entering the target entry's State. Only materializations for that source, or for any source, apply.
 */
function lowerEntryTransition(model: UjgModel, instruction: Extract<LowerInstruction, { kind: "entry-transition" }>, base: Base): TransitionPlanOperation {
  const edge = required(model.graph.entryTransitions, instruction.transition, "EntryTransition");
  if (edge.command === undefined) unsupported(`${edge.id}: this lowering subset requires a Command Surface`);
  const from = required(model.graph.vertices, instruction.source, "State");
  if (from.kind !== "state") invalid(`Expected ${instruction.source} to be State`);
  const target = required(model.graph.entries, instruction.toEntry, "JourneyEntry").state;
  const movement = { id: edge.id, label: edge.label, command: edge.command, from: instruction.source, to: target };
  const materializations = resolveMaterializations(model, edge.id, { sourceStates: [instruction.source] });
  return lowerMovement(model, movement, from, materializations, base);
}

/**
 * Lower a supported Graph movement: Graph endpoints come from `model.graph.vertices`, optional Command Surface observation
 * from Observability, and user input requirements from event-level InputModalityProfiles or declared materializations.
 */
function lowerMovement(
  model: UjgModel,
  movement: Movement,
  from: ModelVertex,
  materializations: readonly ResolvedTransitionMaterialization[],
  base: Base
): TransitionPlanOperation {
  const to = required(model.graph.vertices, movement.to, "State, CompositeState, or JourneyExit");
  const resolved = movement.command === undefined ? undefined : resolveCommandObservation(model, movement.command);
  const effect = model.effect.transitionEffects.get(movement.id);
  const requiredInputModalityProfiles = resolved?.requiredInputModalityProfiles ?? [];
  const interaction: TransitionInteraction = requiredInputModalityProfiles.length || materializations.length
    ? { kind: "input", requiredInputModalityProfiles, materializations }
    : { kind: "none" };
  return {
    ...base, kind: "transition", transition: transitionRef(movement, effect),
    from: graphVertexRef(from), to: graphVertexRef(to),
    effects: resolveTransitionEffects(model, effect), interaction,
    ...(resolved ? { observation: resolved.observation } : {})
  };
}

function lowerControlFlow(model: UjgModel, instruction: Extract<LowerInstruction, { kind: "control-flow" }>, base: Base): ControlFlowPlanOperation {
  const exit = required(model.graph.vertices, instruction.fromExit, "JourneyExit");
  if (exit.kind !== "exit") invalid(`Expected ${instruction.fromExit} to be JourneyExit`);
  return {
    ...base, kind: "control-flow", transition: controlFlowTransitionRef(required(model.graph.transitions, instruction.transition, "Transition")),
    fromExit: labeledRef(exit),
    ...(instruction.toEntry ? { toEntry: entryRef(required(model.graph.entries, instruction.toEntry, "JourneyEntry")) } : {})
  };
}
