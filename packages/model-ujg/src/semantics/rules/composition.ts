// CompositionTransition: from a current State in one child Journey, select a fixed entry of a distinct direct sibling
// of the same CompositeState occurrence. The source keeps its vertex; only the destination sibling changes.
import type { ModelEntryTransition } from "../../graph/model.js";
import type { UjgModel } from "../../model/model.js";
import { edgeFields, entryTransitionInstruction, entryTransitionsAt, siblingFor, sourceFields, type Candidate, type MoveRule } from "../candidates.js";
import { activeJourneys, type Configuration, type JourneyOccurrence } from "../configuration.js";

type Draft = Omit<Candidate, "supported" | "reason">;

function unsupportedReason(model: UjgModel, source: JourneyOccurrence, edge: ModelEntryTransition, sibling: JourneyOccurrence | undefined): string | undefined {
  if (!sibling) return `${model.graph.entries.get(edge.toEntry!)!.journey} is not a direct sibling of ${source.journey} in its CompositeState`;
  if (sibling.status !== "active") return `the target sibling ${sibling.journey} is not active`;
  if (edge.command === undefined) return "a CompositionTransition without a Command needs an execution instruction that does not exist yet";
  return undefined;
}

function candidateFor(model: UjgModel, configuration: Configuration, source: JourneyOccurrence, edge: ModelEntryTransition): Candidate {
  const sibling = siblingFor(model, configuration, source, edge.toEntry!);
  const draft: Draft = {
    rule: "composition", ...sourceFields(source), target: model.graph.entries.get(edge.toEntry!)!.state,
    ...(sibling ? { targetJourney: sibling.id } : {}), ...edgeFields(model, edge), required: false
  };
  const reason = unsupportedReason(model, source, edge, sibling);
  return reason === undefined ? { ...draft, supported: true } : { ...draft, supported: false, reason };
}

export const compositionRule: MoveRule = {
  rule: "composition",
  executable: true,
  candidates(model, configuration) {
    return activeJourneys(configuration)
      .flatMap((source) => entryTransitionsAt(model, source, "composition").map((edge) => candidateFor(model, configuration, source, edge)));
  },
  movement: (_model, _configuration, candidate) => candidate.targetJourney === undefined
    ? undefined
    : { kind: "select", occurrence: candidate.targetJourney, vertex: candidate.target!, entry: candidate.toEntry! },
  instruction: entryTransitionInstruction
};
