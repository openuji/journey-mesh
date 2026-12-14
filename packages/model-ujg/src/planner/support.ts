// What executing a movement needs beyond the Graph, in this binding's terms: a Command to perform it by, or a
// materialization that applies where it is taken from. It says nothing about whether the Graph permits the movement.
import type { GraphCandidate } from "../graph/candidates.js";
import { journeyOccurrence, nestedIn, type Configuration, type OccurrenceId } from "../graph/configuration.js";
import type { GraphModel } from "../graph/model.js";
import type { UjgModel } from "../model/model.js";
import type { Id } from "../modules/core.js";
import { matchingMaterializations } from "../modules/operability.js";

export const operabilityDirection = { forward: "operability:forward", backward: "operability:backward" } as const;

/** The State an occurrence is at, or the active States nested in its CompositeState: where input can start from. */
export function activeSourceStates(model: GraphModel, configuration: Configuration, id: OccurrenceId): readonly Id[] {
  const occurrence = journeyOccurrence(configuration, id);
  const within = [occurrence, ...nestedIn(configuration, occurrence.vertexOccurrence).journeys.map((nested) => journeyOccurrence(configuration, nested))];
  const states = within.filter((item) => item.status === "active" && model.vertices.get(item.vertex)?.kind === "state").map((item) => item.vertex);
  return [...new Set(states)].sort();
}

function missingMaterialization(model: UjgModel, configuration: Configuration, { edge, source, direction }: GraphCandidate): string | undefined {
  const crossed = operabilityDirection[direction!];
  const applicable = matchingMaterializations(model.operability, edge, { direction: crossed, sourceStates: activeSourceStates(model.graph, configuration, source) });
  return applicable.length ? undefined : `AdjacentTransition ${edge} (${crossed}) has no applicable TransitionMaterialization`;
}

function invocationProblem(model: UjgModel, { edge, source, command }: GraphCandidate): string | undefined {
  if (model.condition.guards.has(edge)) return "guarded movement selection needs Condition resolution";
  if (model.effect.transitionEffects.has(edge)) return `${edge} at ${source}: InvokingTransition with Effect is not supported`;
  return command === undefined ? `${edge} at ${source}: an InvokingTransition without a Command is not supported` : undefined;
}

/** Why this binding has no execution instruction for a candidate, if it has none. */
export function executionProblem(model: UjgModel, configuration: Configuration, candidate: GraphCandidate): string | undefined {
  const { rule, edge, source, command } = candidate;
  if (rule === "adjacent") return missingMaterialization(model, configuration, candidate);
  if (rule === "invocation") return invocationProblem(model, candidate);
  if (rule === "exit-continuation") return command === undefined ? undefined : "an exit continuation with a Command is not supported";
  if (command !== undefined) return undefined;
  if (rule === "entry-transition") return `${edge} at ${source}: an OutgoingTransition without a Command is not supported`;
  return `${rule === "composition" ? "a CompositionTransition" : "a movement"} without a Command needs an execution instruction that does not exist yet`;
}
