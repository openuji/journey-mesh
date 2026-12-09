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
} from "@openuji/journey-execution-model";

import { invalid, unsupported } from "../document.js";
import type { Instruction } from "../instruction.js";
import type { Id, UjgModel } from "../model/model.js";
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
  if (instruction.kind === "transition") return lowerTransition(model, instruction.transition, base);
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

function lowerTransition(model: UjgModel, id: Id, base: Base): TransitionPlanOperation {
  const transition = required(model.transitions, id, "Transition");
  if (transition.kind !== "transition" || transition.command === undefined) {
    unsupported(`${transition.id}: this lowering subset requires a Command Surface`);
  }
  return lowerMovement(model, transition, transition.command, resolveMaterializations(model, id), base);
}

/**
 * An entry transition (such as CompositionTransition or InvokingTransition) performed from its actual source State,
 * entering the target entry's State. Only materializations for that source, or for any source, apply.
 */
function lowerEntryTransition(model: UjgModel, instruction: Extract<LowerInstruction, { kind: "entry-transition" }>, base: Base): TransitionPlanOperation {
  const edge = required(model.entryTransitions, instruction.transition, "EntryTransition");
  if (edge.command === undefined) unsupported(`${edge.id}: this lowering subset requires a Command Surface`);
  const target = required(model.entries, instruction.toEntry, "JourneyEntry").state;
  const movement = { id: edge.id, label: edge.label, command: edge.command, from: instruction.source, to: target, effect: edge.effect };
  const materializations = resolveMaterializations(model, edge.id)
    .filter((item) => item.sourceStateId === undefined || item.sourceStateId === instruction.source);
  return lowerMovement(model, movement, edge.command, materializations, base);
}

/**
 * Lower a supported Command-backed Graph movement: Graph endpoints come from `model.vertices`,
 * Command Surface observation from Observability, and user input requirements from either
 * event-level InputModalityProfiles or declared TransitionMaterializations.
 */
function lowerMovement(
  model: UjgModel,
  movement: Movement,
  command: Id,
  materializations: readonly ResolvedTransitionMaterialization[],
  base: Base
): TransitionPlanOperation {
  const from = required(model.vertices, movement.from, "State");
  if (from.kind !== "state") invalid(`Expected ${movement.from} to be State`);
  const to = required(model.vertices, movement.to, "State, CompositeState, or JourneyExit");
  const { observation, requiredInputModalityProfiles } = resolveCommandObservation(model, command);
  const interaction: TransitionInteraction = requiredInputModalityProfiles.length || materializations.length
    ? { kind: "input", requiredInputModalityProfiles, materializations }
    : { kind: "none" };
  return {
    ...base, kind: "transition", transition: transitionRef(movement),
    from: graphVertexRef(from), to: graphVertexRef(to),
    effects: resolveTransitionEffects(model, movement.effect), interaction, observation
  };
}

function lowerControlFlow(model: UjgModel, instruction: Extract<LowerInstruction, { kind: "control-flow" }>, base: Base): ControlFlowPlanOperation {
  const exit = required(model.vertices, instruction.fromExit, "JourneyExit");
  if (exit.kind !== "exit") invalid(`Expected ${instruction.fromExit} to be JourneyExit`);
  return {
    ...base, kind: "control-flow", transition: controlFlowTransitionRef(required(model.transitions, instruction.transition, "Transition")),
    fromExit: labeledRef(exit),
    ...(instruction.toEntry ? { toEntry: entryRef(required(model.entries, instruction.toEntry, "JourneyEntry")) } : {})
  };
}
