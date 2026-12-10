// InvokingTransition: from a current State, activate the invoked Journey at its selected entry with `invokedFrom` set,
// suspending the source until the invoked Journey reaches one of its own JourneyExits.
import type { ModelEntryTransition } from "../../model/model.js";
import { entryCandidates, entryTransitionInstruction, type MoveRule, type ScopeConstraint } from "../candidates.js";
import { ancestry, containment, invokingSource, type Configuration, type JourneyOccurrence, type OccurrenceId } from "../configuration.js";

/** The CompositeState occurrences around the suspended stay of an invoked Journey's source. */
function retainedAround(configuration: Configuration, invoked: JourneyOccurrence): readonly OccurrenceId[] {
  const source = invokingSource(configuration, invoked);
  return Object.freeze(source ? containment(configuration, source.id).flatMap((item) => item.parentScope ?? []) : []);
}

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
  movement: (_model, _configuration, candidate) => ({
    kind: "suspend", occurrence: candidate.source, edge: candidate.edge, ...(candidate.toEntry ? { entry: candidate.toEntry } : {})
  }),
  constraints(configuration) {
    return [...configuration.journeys.values()]
      .filter((item) => item.invokedFrom !== undefined)
      .map((invoked): ScopeConstraint => Object.freeze({
        scope: invoked.id,
        suspended: Object.freeze([invoked.invokedFrom!.source]),
        retained: retainedAround(configuration, invoked),
        description: `invocation ${invoked.invokedFrom!.edge} (${invoked.id})`
      }));
  },
  instruction: entryTransitionInstruction
};
