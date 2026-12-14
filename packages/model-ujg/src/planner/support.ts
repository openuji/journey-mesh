// What executing a movement needs beyond the Graph, in this binding's terms: a Command to perform it by, or a
// materialization that applies where it is taken from. It says nothing about whether the Graph permits the movement.
import type { GraphCandidate } from "../graph/candidates.js";
import type { Configuration } from "../graph/configuration.js";
import type { UjgModel } from "../model/model.js";
import { matchingMaterializations, operabilityDirection } from "../modules/operability.js";
import { inputContext } from "./instructions.js";

function missingMaterialization(model: UjgModel, configuration: Configuration, candidate: GraphCandidate): string | undefined {
  if (matchingMaterializations(model.operability, candidate.edge, inputContext(model.graph, configuration, candidate)).length) return undefined;
  return `AdjacentTransition ${candidate.edge} (${operabilityDirection[candidate.direction!]}) has no applicable TransitionMaterialization`;
}

function invocationProblem(model: UjgModel, { edge, source, command }: GraphCandidate): string | undefined {
  if (model.condition.guards.has(edge)) return "guarded movement selection needs Condition resolution";
  if (model.effect.transitionEffects.has(edge)) return `${edge} at ${source}: InvokingTransition with Effect is not supported`;
  return command === undefined ? `${edge} at ${source}: an InvokingTransition without a Command is not supported` : undefined;
}

/** Why this binding has no execution instruction for a candidate, if it has none. */
export function executionProblem(model: UjgModel, configuration: Configuration, candidate: GraphCandidate): string | undefined {
  const { rule, edge, source, command } = candidate;
  if (candidate.established === false) return `EntrySelector destination ${candidate.toEntry} is structurally possible but unresolved`;
  if (candidate.direction !== undefined) return missingMaterialization(model, configuration, candidate);
  if (rule === "invocation") return invocationProblem(model, candidate);
  if (rule === "exit-continuation") return command === undefined ? undefined : "an exit continuation with a Command is not supported";
  if (command !== undefined && model.graph.vertices.get(configuration.journeys.get(source)!.vertex)?.kind === "composite") {
    return `${edge} at ${source}: a Command-backed Transition leaving a CompositeState is not supported`;
  }
  if (command !== undefined) return undefined;
  if (rule === "entry-transition") return `${edge} at ${source}: an OutgoingTransition without a Command is not supported`;
  return `${rule === "composition" ? "a CompositionTransition" : "a movement"} without a Command needs an execution instruction that does not exist yet`;
}
