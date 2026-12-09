// InvokingTransition: from a current State, activate the invoked Journey at its selected entry with `invokedFrom` set,
// suspending the source until the invoked Journey reaches one of its own JourneyExits.
import type { ModelEntryTransition } from "../../model/model.js";
import { entryCandidates, entryTransitionInstruction, type MoveRule, type ScopeConstraint } from "../candidates.js";
import { ancestry, journeyOccurrence, withJourney, type Configuration, type JourneyOccurrence } from "../configuration.js";
import { activateRoot } from "../scope.js";

function unsupportedReason(configuration: Configuration, source: JourneyOccurrence, edge: ModelEntryTransition): string | undefined {
  const active = ancestry(configuration, source.id).find((item) => item.invokedFrom !== undefined);
  if (active) return `invoking ${edge.id} from inside active invocation ${active.invokedFrom!.edge} (${active.id}) at ${source.id} is not supported`;
  if (edge.toEntry === undefined) return `${edge.id} at ${source.id}: InvokingTransition with EntrySelector is not supported`;
  if (edge.condition !== undefined) return "guarded movement selection needs Condition resolution";
  if (edge.effect !== undefined) return `${edge.id} at ${source.id}: InvokingTransition with Effect is not supported`;
  if (edge.command === undefined) return `${edge.id} at ${source.id}: an InvokingTransition without a Command is not supported`;
  return undefined;
}

export const invocationRule: MoveRule = {
  rule: "invocation",
  executable: true,
  candidates: (model, configuration) =>
    entryCandidates(model, configuration, "invoking", "invocation", (source, edge) => unsupportedReason(configuration, source, edge)),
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
