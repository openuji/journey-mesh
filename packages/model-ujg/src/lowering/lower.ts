// Turns one resolved instruction into an execution operation. Lowering chooses nothing: the instruction says which
// State to observe or which transition to perform, and lowering only looks up what the plan needs to do it.
import {
  keyboardTextEntryInputModalityId,
  type ControlFlowPlanOperation,
  type EntryTarget,
  type JourneySourceReferences,
  type StatePlanOperation,
  type TransitionPlanOperation
} from "@journey-mesh/execution-model";
import type { RequiredMovement, ResolvedStep } from "@journey-mesh/plugin";

import { invalid, unsupported } from "../errors.js";
import { collectionOf, type GraphModel, type ModelTransition } from "../graph/model.js";
import { awaitsMember, type ConcreteMember, type ConcretePosition, type ConcreteScope, type Instruction } from "../instruction.js";
import type { UjgModel } from "../model/model.js";
import { required, type Id } from "../modules/core.js";
import type { Recognition } from "../modules/observability.js";
import { entryRef, graphVertexRef, labeledRef, operationId } from "./refs.js";
import { resolveTransitionEffects } from "./resolvers/effect.js";
import { entryBindingFor } from "./resolvers/entry-binding.js";
import { resolveCommandObservation, resolveStateObservation } from "./resolvers/observability.js";
import { resolveMaterializations } from "./resolvers/operability.js";
import { endpointIri, endpointOf, memberOf, scopeBindings, scopeTarget, scopingOf, type Scoping } from "./resolvers/scope.js";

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
  /** What was recognized on the page: how the members that an operation lies in or at are found. Without it, none is. */
  recognition?: Recognition;
}>;

const graphNodeOf = (instruction: Instruction) => instruction.kind === "state" ? instruction.vertex : instruction.transition;

/** What every step of an instruction has: where it is, who performs it, in which entry. Nothing of what it observes or does. */
export function entryTargetOf(model: UjgModel, instruction: Instruction, context: LowerContext): EntryTarget {
  return { ...stepBase(model, instruction, context), kind: instruction.kind };
}

function stepBase(model: UjgModel, instruction: Instruction, context: LowerContext) {
  const graphNodeId = graphNodeOf(instruction);
  const entryBinding = entryBindingFor(model, context.entry);
  return {
    id: operationId(model.documentId, context.sequence, graphNodeId), sequence: context.sequence,
    actorId: context.actorId, touchpointId: context.touchpointId,
    entry: entryRef(required(model.graph.entries, context.entry, "JourneyEntry")),
    source: { references: { ...context.references, graphNodeId } },
    ...(entryBinding ? { entryBinding } : {})
  };
}

export function lowerStep(model: UjgModel, instruction: Instruction, context: LowerContext): ResolvedStep {
  if (instruction.kind === "state" && awaitsMember(model.graph, instruction)) unsupported(`Concrete member identity at ${instruction.vertex} is unresolved`);
  const base = stepBase(model, instruction, context);
  if (instruction.kind === "state") return lowerState(model, instruction, base, context);
  if (instruction.kind === "transition") return lowerMovement(model, instruction, base, context);
  return lowerControlFlow(model, instruction, base);
}

type Base = Omit<StatePlanOperation, "kind" | "state" | "surface" | "target">;

function lowerState(model: UjgModel, instruction: Extract<Instruction, { kind: "state" }>, base: Base, { where, recognition = [] }: LowerContext): StatePlanOperation {
  const state = required(model.graph.vertices, instruction.vertex, "State");
  if (state.kind !== "state") invalid(`Expected ${instruction.vertex} to be State`);
  const { surface, target } = resolveStateObservation(model, state, where);
  return { ...base, kind: "state", state: labeledRef(state), surface, target: scopeTarget(target, scopingOf(model, recognition, instruction.scope, memberOf(model.graph, instruction))) };
}

/** What an operation takes from the declaration of a transition; the instruction says where it leads. */
const declarationOf = (model: GraphModel, transition: Id): Pick<ModelTransition, "id" | "label" | "command"> =>
  model.transitions.get(transition) ?? required(model.entryTransitions, transition, "a transition");

/** A Command is invoked on the object of the member the movement leaves, or else of the one it enters, inside the members around that. */
function commandScoping(model: UjgModel, { from, to }: Extract<Instruction, { kind: "transition" }>, recognition: Recognition): Scoping {
  const at = from.member === undefined && to.member !== undefined ? to : from;
  return scopingOf(model, recognition, at.scope, memberOf(model.graph, at));
}

/** The members the two ends of a movement lie at or in. An end that leaves the Journey, as a JourneyExit does, is at none. */
function endpointsOf(model: UjgModel, { from, to }: Extract<Instruction, { kind: "transition" }>, recognition: Recognition, leaves: boolean): Pick<RequiredMovement, "sourceLocator" | "destinationLocator"> {
  const endpoint = (at: ConcretePosition) => endpointOf(scopingOf(model, recognition, at.scope, memberOf(model.graph, at)));
  const sourceLocator = endpoint(from), destinationLocator = leaves ? undefined : endpoint(to);
  return { ...(sourceLocator ? { sourceLocator } : {}), ...(destinationLocator ? { destinationLocator } : {}) };
}

/**
 * A movement that takes user interaction, because a Command is invoked or because it crosses to an adjacent State. How
 * it is performed stays open: a missing declaration never means that no input is needed.
 */
function lowerMovement(model: UjgModel, instruction: Extract<Instruction, { kind: "transition" }>, base: Base, { where, recognition = [] }: LowerContext): RequiredMovement {
  const { direction, sourceStates } = instruction;
  const declared = declarationOf(model.graph, instruction.transition);
  const { command } = declared;
  const from = required(model.graph.vertices, instruction.from.vertex, "State or CompositeState");
  if (command !== undefined && from.kind !== "state") unsupported(`${instruction.transition}: a Command-backed Transition leaving a CompositeState is not supported`);
  if (command === undefined && direction === undefined) unsupported(`${instruction.transition} has no Command, and is not crossed as an AdjacentTransition`);
  const to = required(model.graph.vertices, instruction.to.vertex, "State, CompositeState, or JourneyExit");
  const found = command === undefined ? undefined : resolveCommandObservation(model, command);
  const observation = found && { ...found, bindings: scopeBindings(found.bindings, commandScoping(model, instruction, recognition)) };
  const effect = model.effect.transitionEffects.get(instruction.transition);
  const requiredInputModalityProfiles = observation?.bindings.flatMap((binding) => binding.requiredInputModalityProfiles) ?? [];
  return {
    ...base, kind: "required-movement",
    transition: { ...labeledRef(declared), from: from.id, to: to.id, effectRef: effect },
    from: graphVertexRef(from), to: graphVertexRef(to),
    effects: resolveTransitionEffects(model, effect), requiredInputModalityProfiles,
    ...(observation ? { observation } : {}),
    sourceStates, ...endpointsOf(model, instruction, recognition, to.kind === "exit"),
    ...(direction ? { direction } : {}),
    ...(observation || to.kind !== "state" ? {} : { destination: scopeTarget(resolveStateObservation(model, to, where).target, scopingOf(model, recognition, instruction.to.scope, memberOf(model.graph, instruction.to))) })
  };
}

/** Producer text entry without derived steps requires a single-modality InputModalityProfile and an observable target. */
function supportsProducerTextEntry(movement: RequiredMovement): boolean {
  return movement.observation !== undefined
    && movement.requiredInputModalityProfiles.some((entry) =>
      entry.modalities.length === 1 && entry.modalities[0]!.id === keyboardTextEntryInputModalityId
    );
}

/**
 * Complete a resolved movement with the model's materialisations. Completing without materialisations is allowed
 * exclusively for explicitly supported single-modality producer text entry with an observable target.
 */
export function completeMovement(model: UjgModel, movement: RequiredMovement, producerModalityId?: string): TransitionPlanOperation {
  const { kind: _kind, requiredInputModalityProfiles, direction, sourceStates, destination: _destination, sourceLocator, destinationLocator, ...operation } = movement;
  const resolved = resolveMaterializations(model, operation.transition.id, {
    direction, sourceStates, sourceLocator: sourceLocator && endpointIri(sourceLocator), destinationLocator: destinationLocator && endpointIri(destinationLocator)
  });
  if (!resolved.materializations.length) {
    if (producerModalityId !== undefined && producerModalityId !== keyboardTextEntryInputModalityId) {
      unsupported(`${operation.transition.id}: cannot complete without derived materialisations for modality ${producerModalityId}`);
    }
    if (!supportsProducerTextEntry(movement)) {
      unsupported(`${operation.transition.id}: cannot complete without materialisations unless a single-modality ${keyboardTextEntryInputModalityId} InputModalityProfile and an observable target are declared`);
    }
  }
  return {
    ...operation, kind: "transition",
    interaction: { kind: "input", requiredInputModalityProfiles, ...resolved }
  };
}

function lowerControlFlow(model: UjgModel, instruction: Extract<Instruction, { kind: "control-flow" }>, base: Base): ControlFlowPlanOperation {
  const { transition, from, to, fromExit, toEntry } = instruction;
  return {
    ...base, kind: "control-flow", transition: { ...labeledRef(declarationOf(model.graph, transition)), from: from.vertex, to: to.vertex, fromExitRef: fromExit, toEntryRef: toEntry },
    fromExit: labeledRef(required(model.graph.vertices, fromExit, "JourneyExit")),
    ...(toEntry ? { toEntry: entryRef(required(model.graph.entries, toEntry, "JourneyEntry")) } : {})
  };
}
