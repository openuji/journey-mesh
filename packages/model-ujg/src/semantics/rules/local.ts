// Local declarations supply ownership, oriented endpoints and the trigger. Occurrences supply the live source and child.
import { crossingDirections, localEdgesAt, type LocalEdge } from "../../model/local-edges.js";
import { matchingMaterializations, type Id, type UjgModel } from "../../model/model.js";
import { edgeFields, sourceFields, type Candidate, type CandidateBuckets, type CandidateFamily, type ExecutableMoveRule, type MoveRule } from "../candidates.js";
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

function collect(
  model: UjgModel, configuration: Configuration, offers: Readonly<CandidateBuckets>, source: JourneyOccurrence, child?: JourneyOccurrence
) {
  for (const edge of localEdgesAt(model, source, child?.vertex)) {
    const rule = localRule(edge, configuration);
    const bucket = offers[rule];
    if (!bucket) continue;
    const reason = handlers[rule].unsupported(edge, model, configuration, source);
    bucket.push({
      rule, ...(rule !== "state-collection" && edge.collection && { collection: edge.collection }), ...sourceFields(source), ...edgeFields(model, edge.declaration), target: edge.to,
      ...(edge.direction && { direction: edge.direction }), ...(child && { child: child.id }), required: child !== undefined,
      supported: reason === undefined, ...(reason === undefined ? {} : { reason })
    });
  }
}

const localCandidates: CandidateFamily = {
  discover(model, configuration, offers) {
    for (const source of activeJourneys(configuration)) {
      collect(model, configuration, offers, source);
      for (const id of configuration.composites.get(source.vertexOccurrence)?.children ?? []) {
        const child = journeyOccurrence(configuration, id);
        if (child.status === "exited") collect(model, configuration, offers, source, child);
      }
    }
  }
};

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

type UnsupportedReason = (edge: LocalEdge, model: UjgModel, before: Configuration, source: JourneyOccurrence) => string | undefined;

const executable = (unsupported: UnsupportedReason) => ({ executable: true, movement: localMovement, instruction, unsupported }) as const;

const handlers = {
  transition: executable(({ declaration }) => declaration.command ? undefined : "a movement without a Command needs an execution instruction that does not exist yet"),
  "exit-continuation": executable(({ declaration }) => declaration.command && "an exit continuation with a Command is not supported"),
  adjacent: executable(({ declaration, direction }, model, before, source) => {
    const query = adjacencyQuery(model, before, source, declaration.id, direction);
    if (!matchingMaterializations(model, declaration.id, query).length) return `AdjacentTransition ${declaration.id} (${query.direction}) has no applicable TransitionMaterialization`;
  }),
  "state-collection": {
    executable: false as const, footprint: localFootprint,
    unsupported: (edge: LocalEdge) => `StateCollection ${edge.collection} execution is not implemented`
  }
};

export const localRules: readonly MoveRule[] = Object.entries(handlers).map(([rule, handler]) => ({
  rule: rule as LocalRule, candidates: localCandidates, ...handler
}));
