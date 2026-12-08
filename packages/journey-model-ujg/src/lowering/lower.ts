// Turns one resolved instruction into an execution operation. Lowering chooses nothing: the instruction says which
// State to observe or which transition to perform, and lowering only looks up what the plan needs to do it.
import type { ControlFlowPlanOperation, JourneyPlanOperation, JourneySourceReferences, StatePlanOperation, TransitionPlanOperation } from "@openuji/journey-execution-model";

import { invalid, unsupported } from "../document.js";
import type { Instruction } from "../instruction.js";
import type { Id, UjgModel } from "../model/model.js";
import { controlFlowTransitionRef, entryRef, labeledRef, operationId, required, transitionRef } from "./refs.js";
import { resolveTransitionEffects } from "./resolvers/effect.js";
import { resolveStateObservationTarget, resolveTransitionActivation, stateObservationProblem, surfaceRef } from "./resolvers/observability.js";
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
  if (instruction.kind === "composition" || instruction.kind === "invocation") return lowerEntryTransition(model, instruction, base);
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
  const activation = resolveTransitionActivation(model, transition);
  return {
    ...base, kind: "transition", transition: transitionRef(transition), from: activation.from, to: activation.to,
    surface: surfaceRef(model, transition.command!), activation,
    materializations: resolveMaterializations(model, id), effects: resolveTransitionEffects(model, transition.effect)
  };
}

/**
 * A CompositionTransition or InvokingTransition as the transition it is: performed from its actual source State,
 * entering the target entry's State. Only materializations for that source, or for any source, apply.
 */
function lowerEntryTransition(model: UjgModel, instruction: Extract<LowerInstruction, { kind: "composition" | "invocation" }>, base: Base): TransitionPlanOperation {
  const expected = instruction.kind === "composition" ? "composition" : "invoking";
  const label = instruction.kind === "composition" ? "CompositionTransition" : "InvokingTransition";
  const edge = required(model.entryTransitions, instruction.transition, label);
  if (edge.kind !== expected) invalid(`Expected ${edge.id} to be ${label}`);
  const movement = { id: edge.id, label: edge.label, command: edge.command, from: instruction.source, to: required(model.entries, edge.toEntry!, "JourneyEntry").state, effect: edge.effect };
  const activation = resolveTransitionActivation(model, movement);
  return {
    ...base, kind: "transition", transition: transitionRef(movement), from: activation.from, to: activation.to,
    surface: surfaceRef(model, edge.command!), activation,
    materializations: resolveMaterializations(model, edge.id).filter((item) => item.sourceStateId === undefined || item.sourceStateId === instruction.source),
    effects: resolveTransitionEffects(model, edge.effect)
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
