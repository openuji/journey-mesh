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

import { crossingDirections } from "../model/local-edges.js";
import { invalid, unsupported } from "../document.js";
import type { Instruction } from "../instruction.js";
import type { Id, ModelTransition, ModelVertex, UjgModel } from "../model/model.js";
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
    entry: entryRef(required(model.entries, context.entry, "JourneyEntry")),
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
  const state = required(model.vertices, vertex, "State");
  const problem = state.kind === "state" ? stateObservationProblem(model, vertex) : undefined;
  if (problem !== undefined) unsupported(where === undefined ? problem : `${where}: ${problem}`);
  return { ...base, kind: "state", state: labeledRef(state), surface: surfaceRef(model, vertex), target: resolveStateObservationTarget(model, vertex) };
}

function lowerTransition(model: UjgModel, instruction: Extract<LowerInstruction, { kind: "transition" }>, base: Base): TransitionPlanOperation {
  const transition = required(model.transitions, instruction.transition, "Transition");
  if (transition.kind === "adjacent") return lowerAdjacentTransition(model, transition, instruction, base);
  if (instruction.direction !== undefined || instruction.sourceStates !== undefined) {
    invalid(`${transition.id}: Transition instruction cannot specify adjacency direction or sourceStates`);
  }
  if (transition.command === undefined) {
    unsupported(`${transition.id}: this lowering subset requires a Command Surface`);
  }
  const from = required(model.vertices, transition.from, "State");
  if (from.kind !== "state") invalid(`Expected ${transition.from} to be State`);
  return lowerMovement(model, transition, from, resolveMaterializations(model, transition.id), base);
}

function lowerAdjacentTransition(
  model: UjgModel,
  transition: Extract<ModelTransition, { kind: "adjacent" }>,
  instruction: Extract<LowerInstruction, { kind: "transition" }>,
  base: Base
): TransitionPlanOperation {
  const { direction, sourceStates } = instruction;
  const oriented = transition.crossings.find(edge => crossingDirections[edge.direction] === direction);
  if (!oriented) {
    invalid(`${transition.id}: AdjacentTransition instruction requires direction operability:forward or operability:backward`);
  }
  const from = required(model.vertices, oriented.from, "State or CompositeState");
  if (from.kind === "exit") invalid(`Expected ${from.id} to be State or CompositeState`);
  if (from.kind === "composite" && sourceStates === undefined) {
    invalid(`${transition.id}: AdjacentTransition leaving CompositeState ${from.id} requires active sourceStates`);
  }
  const materializations = resolveMaterializations(model, transition.id, { direction, sourceStates });
  if (!materializations.length) {
    unsupported(`AdjacentTransition ${transition.id} (${direction}) has no applicable TransitionMaterialization`);
  }
  return lowerMovement(model, { ...transition, ...oriented }, from, materializations, base);
}

/**
 * An entry transition (CompositionTransition, InvokingTransition, or OutgoingTransition) performed from its actual source State,
 * entering the target entry's State. Only materializations for that source, or for any source, apply.
 */
function lowerEntryTransition(model: UjgModel, instruction: Extract<LowerInstruction, { kind: "entry-transition" }>, base: Base): TransitionPlanOperation {
  const edge = required(model.entryTransitions, instruction.transition, "EntryTransition");
  if (edge.command === undefined) unsupported(`${edge.id}: this lowering subset requires a Command Surface`);
  const from = required(model.vertices, instruction.source, "State");
  if (from.kind !== "state") invalid(`Expected ${instruction.source} to be State`);
  const target = required(model.entries, instruction.toEntry, "JourneyEntry").state;
  const movement = { id: edge.id, label: edge.label, command: edge.command, from: instruction.source, to: target, effect: edge.effect };
  const materializations = resolveMaterializations(model, edge.id, { sourceStates: [instruction.source] });
  return lowerMovement(model, movement, from, materializations, base);
}

/**
 * Lower a supported Graph movement: Graph endpoints come from `model.vertices`, optional Command Surface observation
 * from Observability, and user input requirements from event-level InputModalityProfiles or declared materializations.
 */
function lowerMovement(
  model: UjgModel,
  movement: Movement,
  from: ModelVertex,
  materializations: readonly ResolvedTransitionMaterialization[],
  base: Base
): TransitionPlanOperation {
  const to = required(model.vertices, movement.to, "State, CompositeState, or JourneyExit");
  const resolved = movement.command === undefined ? undefined : resolveCommandObservation(model, movement.command);
  const requiredInputModalityProfiles = resolved?.requiredInputModalityProfiles ?? [];
  const interaction: TransitionInteraction = requiredInputModalityProfiles.length || materializations.length
    ? { kind: "input", requiredInputModalityProfiles, materializations }
    : { kind: "none" };
  return {
    ...base, kind: "transition", transition: transitionRef(movement),
    from: graphVertexRef(from), to: graphVertexRef(to),
    effects: resolveTransitionEffects(model, movement.effect), interaction,
    ...(resolved ? { observation: resolved.observation } : {})
  };
}

function lowerControlFlow(model: UjgModel, instruction: Extract<LowerInstruction, { kind: "control-flow" }>, base: Base): ControlFlowPlanOperation {
  const edge = required(model.transitions, instruction.transition, "Transition");
  if (edge.fromExit === undefined) invalid(`${edge.id}: control-flow requires a declared child exit`);
  const exit = required(model.vertices, edge.fromExit, "JourneyExit");
  if (exit.kind !== "exit") invalid(`Expected ${edge.fromExit} to be JourneyExit`);
  return {
    ...base, kind: "control-flow", transition: controlFlowTransitionRef(edge),
    fromExit: labeledRef(exit),
    ...(edge.toEntry ? { toEntry: entryRef(required(model.entries, edge.toEntry, "JourneyEntry")) } : {})
  };
}
