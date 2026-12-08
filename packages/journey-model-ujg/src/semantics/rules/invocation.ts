// InvokingTransition: from a current State, activate the invoked Journey at its selected entry with `invokedFrom` set,
// suspending the source until the invoked Journey reaches one of its own JourneyExits.
import type { ModelEntryTransition, UjgModel } from "../../model/model.js";
import { edgeFields, entryTransitionInstruction, entryTransitionsAt, type Candidate, type MoveRule, type ScopeConstraint } from "../candidates.js";
import { activeJourneys, ancestry, journeyOccurrence, withJourney, type Configuration, type JourneyOccurrence } from "../configuration.js";
import { activateRoot } from "../scope.js";

type Draft = Omit<Candidate, "supported" | "reason">;

function unsupportedReason(configuration: Configuration, source: JourneyOccurrence, edge: ModelEntryTransition): string | undefined {
  const active = ancestry(configuration, source.id).find((item) => item.invokedFrom !== undefined);
  if (active) return `invoking ${edge.id} from inside active invocation ${active.invokedFrom!.edge} (${active.id}) at ${source.id} is not supported`;
  if (edge.toEntry === undefined) return `${edge.id} at ${source.id}: InvokingTransition with EntrySelector is not supported`;
  if (edge.condition !== undefined) return "guarded movement selection needs Condition resolution";
  if (edge.command === undefined) return `${edge.id} at ${source.id}: an InvokingTransition without a Command is not supported`;
  return undefined;
}

function candidateFor(model: UjgModel, configuration: Configuration, source: JourneyOccurrence, edge: ModelEntryTransition): Candidate {
  const entry = edge.toEntry === undefined ? undefined : model.entries.get(edge.toEntry);
  const draft: Draft = {
    rule: "invocation", source: source.id, sourceVertex: source.vertexOccurrence, ...(entry ? { target: entry.state } : {}), ...edgeFields(model, edge), required: false
  };
  const reason = unsupportedReason(configuration, source, edge);
  return reason === undefined ? { ...draft, supported: true } : { ...draft, supported: false, reason };
}

export const invocationRule: MoveRule = {
  rule: "invocation",
  executable: true,
  candidates(model, configuration) {
    return activeJourneys(configuration)
      .flatMap((source) => entryTransitionsAt(model, source, "invoking").map((edge) => candidateFor(model, configuration, source, edge)));
  },
  footprint(_model, _configuration, candidate) {
    return { reads: new Set([candidate.source]), writes: new Set([candidate.source]) };
  },
  constraints(configuration) {
    return [...configuration.journeys.values()]
      .filter((item) => item.invokedFrom !== undefined)
      .map((invoked): ScopeConstraint => Object.freeze({
        scope: invoked.id,
        suspended: Object.freeze([invoked.invokedFrom!.source]),
        description: `invocation ${invoked.invokedFrom!.edge} (${invoked.id})`
      }));
  },
  apply(model, configuration, candidate) {
    const source = journeyOccurrence(configuration, candidate.source);
    const { configuration: activated, occurrence } = activateRoot(model, configuration, candidate.toEntry!);
    return withJourney(activated, {
      ...journeyOccurrence(activated, occurrence),
      invokedFrom: Object.freeze({ edge: candidate.edge, source: source.vertexOccurrence })
    });
  },
  instruction: entryTransitionInstruction
};
