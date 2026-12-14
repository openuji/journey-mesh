// Turns one resolved instruction into an execution operation. Lowering chooses nothing: the instruction says which
// State to observe or which transition to perform, and lowering only looks up what the plan needs to do it.
import type {
  ControlFlowPlanOperation,
  JourneyPlanOperation,
  JourneySourceReferences,
  StatePlanOperation,
  TransitionInteraction,
  TransitionPlanOperation
} from "@journey-mesh/execution-model";

import { invalid, unsupported } from "../errors.js";
import type { GraphModel, ModelTransition } from "../graph/model.js";
import type { Instruction } from "../instruction.js";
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

export function lowerStep(model: UjgModel, instruction: Instruction, context: LowerContext): JourneyPlanOperation {
  const graphNodeId = graphNodeOf(instruction);
  if (instruction.kind === "state") {
    const member = instruction.member ?? instruction.scope.find((part) => part.member)?.member?.key;
    if (member !== undefined) unsupported(`Concrete member ${member} requires member-specific execution information`);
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
  if (instruction.kind === "transition") return lowerTransition(model, instruction, base);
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
 * A movement the user performs, by a Command, by a materialization that applies where it is taken, or by both. The
 * operation requires the input those declare.
 */
function lowerTransition(model: UjgModel, instruction: Extract<Instruction, { kind: "transition" }>, base: Base): TransitionPlanOperation {
  const declared = declarationOf(model.graph, instruction.transition);
  const { command } = declared;
  const from = required(model.graph.vertices, instruction.from.vertex, "State or CompositeState");
  if (command !== undefined && from.kind !== "state") unsupported(`${instruction.transition}: a Command-backed Transition leaving a CompositeState is not supported`);
  const materializations = resolveMaterializations(model, instruction.transition, instruction);
  if (command === undefined && !materializations.length) unsupported(`${instruction.transition} has neither a Command nor an applicable TransitionMaterialization`);
  const to = required(model.graph.vertices, instruction.to.vertex, "State, CompositeState, or JourneyExit");
  const observation = command === undefined ? undefined : resolveCommandObservation(model, command);
  const effect = model.effect.transitionEffects.get(instruction.transition);
  const requiredInputModalityProfiles = observation?.bindings.flatMap((binding) => binding.requiredInputModalityProfiles) ?? [];
  const interaction: TransitionInteraction = requiredInputModalityProfiles.length || materializations.length
    ? { kind: "input", requiredInputModalityProfiles, materializations }
    : { kind: "none" };
  return {
    ...base, kind: "transition", transition: { ...labeledRef(declared), from: from.id, to: to.id, effectRef: effect },
    from: graphVertexRef(from), to: graphVertexRef(to),
    effects: resolveTransitionEffects(model, effect), interaction,
    ...(observation ? { observation } : {})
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
