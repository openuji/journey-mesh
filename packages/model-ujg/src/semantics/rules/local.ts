// Local declarations supply ownership, oriented endpoints and the trigger. Occurrences supply the live source and child.
import { crossingDirections, localEdgesAt, type LocalEdge } from "../../model/local-edges.js";
import { matchingMaterializations, type Id, type UjgModel } from "../../model/model.js";
import { edgeFields, sourceFields, type Candidate, type ExecutableMoveRule, type MoveRule } from "../candidates.js";
import { activeJourneys, journeyOccurrence, nestedIn, type Configuration, type JourneyOccurrence } from "../configuration.js";
import { localFootprint } from "../footprint.js";
import { localRule, selectionOf, type Movement } from "../movement.js";

function activeSourceStates(model: UjgModel, configuration: Configuration, source: JourneyOccurrence): Id[] {
  const stays = [source, ...nestedIn(configuration, source.vertexOccurrence).journeys.map(id => journeyOccurrence(configuration, id))];
  return [...new Set(stays.filter(stay => stay.status === "active" && model.vertices.get(stay.vertex)?.kind === "state").map(stay => stay.vertex))].sort();
}

function adjacencyQuery(model: UjgModel, before: Configuration, source: JourneyOccurrence, id: Id, direction: Candidate["direction"]) {
  if (direction === undefined || !Object.hasOwn(crossingDirections, direction)) {
    throw new Error(`AdjacentTransition ${id} candidate requires direction "forward" or "backward"`);
  }
  return { direction: crossingDirections[direction], sourceStates: activeSourceStates(model, before, source) };
}

type LocalRule = ReturnType<typeof localRule>;

function candidatesFor<S extends Pick<Candidate, "supported" | "reason">>(
  rule: LocalRule, support: (edge: LocalEdge, model: UjgModel, configuration: Configuration, source: JourneyOccurrence) => S
) {
  return (model: UjgModel, configuration: Configuration) => activeJourneys(configuration).flatMap(source => {
    const children = configuration.composites.get(source.vertexOccurrence)?.children ?? [];
    const exited = children.map(id => journeyOccurrence(configuration, id)).filter(child => child.status === "exited");
    return [undefined, ...exited].flatMap(child => localEdgesAt(model, source, child?.vertex)
      .filter(edge => localRule(edge) === rule)
      .map(edge => ({
        rule, ...sourceFields(source), ...edgeFields(model, edge), target: edge.to,
        ...(edge.direction && { direction: edge.direction }), ...(child && { child: child.id }), required: child !== undefined,
        ...support(edge, model, configuration, source)
      })));
  });
}

function localMovement(model: UjgModel, _before: Configuration, candidate: Candidate): Movement {
  const target = model.vertices.get(candidate.target!)!;
  if (target.kind === "exit") return { kind: "exit", occurrence: candidate.source, exit: target.id };
  return { kind: "enter", occurrence: candidate.source, vertex: target.id, selection: selectionOf(model, candidate.toEntry) };
}

const instruction: ExecutableMoveRule["instruction"] = (model, before, candidate) => {
  const continuation = candidate.rule === "exit-continuation";
  const stay = journeyOccurrence(before, continuation ? candidate.child! : candidate.source);
  const transition = candidate.edge;
  const context = { occurrence: stay.id, entry: stay.entry };
  if (continuation) return { ...context, instruction: { kind: "control-flow", transition } };
  const query = candidate.rule === "adjacent" ? adjacencyQuery(model, before, stay, transition, candidate.direction) : {};
  return { ...context, instruction: { kind: "transition", transition, ...query } };
};

function executable(
  rule: Exclude<LocalRule, "state-collection">,
  unsupported: (edge: LocalEdge, model: UjgModel, before: Configuration, source: JourneyOccurrence) => string | undefined
): ExecutableMoveRule {
  const candidates = candidatesFor(rule, (edge, model, before, source) => {
    const reason = unsupported(edge, model, before, source);
    return reason === undefined ? { supported: true } : { supported: false, reason };
  });
  return { rule, executable: true, candidates, movement: localMovement, instruction };
}

export const localRules: readonly MoveRule[] = [
  executable("transition", edge => edge.command ? undefined : "a movement without a Command needs an execution instruction that does not exist yet"),
  executable("exit-continuation", edge => edge.command && "an exit continuation with a Command is not supported"),
  executable("adjacent", (edge, model, before, source) => {
    const query = adjacencyQuery(model, before, source, edge.id, edge.direction);
    if (!matchingMaterializations(model, edge.id, query).length) return `AdjacentTransition ${edge.id} (${query.direction}) has no applicable TransitionMaterialization`;
  }),
  {
    rule: "state-collection", executable: false, footprint: localFootprint,
    candidates: candidatesFor("state-collection", edge => ({
      supported: false as const, reason: `StateCollection ${edge.collection} execution is not implemented`
    }))
  }
];
