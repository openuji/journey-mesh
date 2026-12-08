// CompositionTransition: from a current State in one child Journey, select a fixed entry of a distinct direct sibling
// of the same CompositeState occurrence. The source keeps its vertex; only the destination sibling changes.
import type { ModelEntryTransition, UjgModel } from "../../model/model.js";
import { conditionSetsOf, entryTransitionInstruction, type Candidate, type MoveRule } from "../candidates.js";
import { journeyOccurrence, type Configuration, type JourneyOccurrence } from "../configuration.js";
import { subtree } from "../footprint.js";
import { selectVertex } from "../scope.js";

type Draft = Omit<Candidate, "supported" | "reason">;

function compositionsAt(model: UjgModel, occurrence: JourneyOccurrence): ModelEntryTransition[] {
  const vertex = model.vertices.get(occurrence.vertex);
  if (vertex?.kind !== "state") return [];
  return vertex.toEntryTransitions.map((id) => model.entryTransitions.get(id)!).filter((item) => item.kind === "composition");
}

/** The direct sibling Journey occurrence that owns the target entry, in the source's own CompositeState occurrence. */
function siblingFor(model: UjgModel, configuration: Configuration, source: JourneyOccurrence, edge: ModelEntryTransition): JourneyOccurrence | undefined {
  const owner = model.entries.get(edge.toEntry!)!.journey;
  const scope = source.parentScope === undefined ? undefined : configuration.composites.get(source.parentScope);
  return scope?.children.map((id) => journeyOccurrence(configuration, id)).find((child) => child.journey === owner && child.id !== source.id);
}

function unsupportedReason(model: UjgModel, source: JourneyOccurrence, edge: ModelEntryTransition, sibling: JourneyOccurrence | undefined): string | undefined {
  if (!sibling) return `${model.entries.get(edge.toEntry!)!.journey} is not a direct sibling of ${source.journey} in its CompositeState`;
  if (sibling.status !== "active") return `the target sibling ${sibling.journey} is not active`;
  if (edge.condition !== undefined) return "guarded movement selection needs Condition resolution";
  if (edge.command === undefined) return "a CompositionTransition without a Command needs an execution instruction that does not exist yet";
  return undefined;
}

function candidateFor(model: UjgModel, configuration: Configuration, source: JourneyOccurrence, edge: ModelEntryTransition): Candidate {
  const sibling = siblingFor(model, configuration, source, edge);
  const draft: Draft = {
    rule: "composition", edge: edge.id, source: source.id, sourceVertex: source.vertexOccurrence, toEntry: edge.toEntry,
    target: model.entries.get(edge.toEntry!)!.state, ...(sibling ? { targetJourney: sibling.id } : {}),
    ...(edge.command ? { command: edge.command } : {}), ...(edge.condition ? { guard: edge.condition } : {}),
    conditionSets: conditionSetsOf(model, edge.id), required: false
  };
  const reason = unsupportedReason(model, source, edge, sibling);
  return reason === undefined ? { ...draft, supported: true } : { ...draft, supported: false, reason };
}

export const compositionRule: MoveRule = {
  rule: "composition",
  executable: true,
  candidates(model, configuration) {
    return [...configuration.journeys.values()].filter((item) => item.status === "active")
      .flatMap((source) => compositionsAt(model, source).map((edge) => candidateFor(model, configuration, source, edge)));
  },
  footprint(_model, configuration, candidate) {
    if (!candidate.targetJourney) return { reads: new Set([candidate.source]), writes: new Set() };
    const target = journeyOccurrence(configuration, candidate.targetJourney);
    return {
      reads: new Set([candidate.source, target.id]),
      writes: new Set(target.vertex === candidate.target ? [target.id] : subtree(configuration, target))
    };
  },
  /** Replaces the sibling's vertex and nested scopes; an already-current target keeps them and records the entry. */
  apply: (model, configuration, candidate) => selectVertex(model, configuration, candidate.targetJourney!, { vertex: candidate.target!, entry: candidate.toEntry! }),
  instruction: entryTransitionInstruction
};
