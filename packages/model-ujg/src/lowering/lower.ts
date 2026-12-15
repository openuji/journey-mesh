// Turns one resolved instruction into an execution operation. Lowering chooses nothing: the instruction says which
// State to observe or which transition to perform, and lowering only looks up what the plan needs to do it.
import {
  keyboardTextEntryInputModalityId,
  type ControlFlowPlanOperation,
  type JourneySourceReferences,
  type StatePlanOperation,
  type TransitionPlanOperation
} from "@journey-mesh/execution-model";
import type { RequiredMovement, ResolvedStep } from "@journey-mesh/plugin";

import { invalid, unsupported } from "../errors.js";
import type { GraphModel, ModelTransition } from "../graph/model.js";
import { awaitsMember, type Instruction } from "../instruction.js";
import type { UjgModel } from "../model/model.js";
import { required, type Id } from "../modules/core.js";
import { entryRef, graphVertexRef, labeledRef, operationId } from "./refs.js";
import { resolveTransitionEffects } from "./resolvers/effect.js";
import { entryBindingFor } from "./resolvers/entry-binding.js";
import { resolveCommandObservation, resolveStateObservation } from "./resolvers/observability.js";
import { resolveMaterializations } from "./resolvers/operability.js";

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

const graphNodeOf = (instruction: Instruction) => instruction.kind === "state" ? instruction.vertex : instruction.transition;

export function lowerStep(model: UjgModel, instruction: Instruction, context: LowerContext): ResolvedStep {
  const graphNodeId = graphNodeOf(instruction);
  if (instruction.kind === "state") {
    const member = instruction.member ?? instruction.scope.find((part) => part.member)?.member?.key;
    if (member !== undefined) unsupported(`Concrete member ${member} requires member-specific execution information`);
    if (awaitsMember(model.graph, instruction)) unsupported(`Concrete member identity at ${instruction.vertex} is unresolved`);
  }
  const entryBinding = entryBindingFor(model, context.entry);
  const base = {
    id: operationId(model.documentId, context.sequence, graphNodeId), sequence: context.sequence,
    actorId: context.actorId, touchpointId: context.touchpointId,
    entry: entryRef(required(model.graph.entries, context.entry, "JourneyEntry")),
    source: { references: { ...context.references, graphNodeId } },
    ...(entryBinding ? { entryBinding } : {})
  };
  if (instruction.kind === "state") return lowerState(model, instruction.vertex, base, context.where);
  if (instruction.kind === "transition") return lowerMovement(model, instruction, base, context.where);
  return lowerControlFlow(model, instruction, base);
}

type Base = Omit<StatePlanOperation, "kind" | "state" | "surface" | "target">;

function lowerState(model: UjgModel, vertex: Id, base: Base, where: string | undefined): StatePlanOperation {
  const state = required(model.graph.vertices, vertex, "State");
  if (state.kind !== "state") invalid(`Expected ${vertex} to be State`);
  return { ...base, kind: "state", state: labeledRef(state), ...resolveStateObservation(model, state, where) };
}

/** What an operation takes from the declaration of a transition; the instruction says where it leads. */
const declarationOf = (model: GraphModel, transition: Id): Pick<ModelTransition, "id" | "label" | "command"> =>
  model.transitions.get(transition) ?? required(model.entryTransitions, transition, "a transition");

/**
 * A movement that takes user interaction, because a Command is invoked or because it crosses to an adjacent State. How
 * it is performed stays open: a missing declaration never means that no input is needed.
 */
function lowerMovement(model: UjgModel, instruction: Extract<Instruction, { kind: "transition" }>, base: Base, where: string | undefined): RequiredMovement {
  const { direction, sourceStates } = instruction;
  const declared = declarationOf(model.graph, instruction.transition);
  const { command } = declared;
  const from = required(model.graph.vertices, instruction.from.vertex, "State or CompositeState");
  if (command !== undefined && from.kind !== "state") unsupported(`${instruction.transition}: a Command-backed Transition leaving a CompositeState is not supported`);
  if (command === undefined && direction === undefined) unsupported(`${instruction.transition} has no Command, and is not crossed as an AdjacentTransition`);
  const to = required(model.graph.vertices, instruction.to.vertex, "State, CompositeState, or JourneyExit");
  const observation = command === undefined ? undefined : resolveCommandObservation(model, command);
  const effect = model.effect.transitionEffects.get(instruction.transition);
  const requiredInputModalityProfiles = observation?.bindings.flatMap((binding) => binding.requiredInputModalityProfiles) ?? [];
  return {
    ...base, kind: "required-movement",
    transition: { ...labeledRef(declared), from: from.id, to: to.id, effectRef: effect },
    from: graphVertexRef(from), to: graphVertexRef(to),
    effects: resolveTransitionEffects(model, effect), requiredInputModalityProfiles,
    ...(observation ? { observation } : {}),
    sourceStates,
    ...(direction ? { direction } : {}),
    ...(observation || to.kind !== "state" ? {} : { destination: resolveStateObservation(model, to, where).target })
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
  const { kind: _kind, requiredInputModalityProfiles, direction, sourceStates, destination: _destination, ...operation } = movement;
  const resolved = resolveMaterializations(model, operation.transition.id, { direction, sourceStates });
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
