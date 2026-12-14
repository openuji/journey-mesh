// InvokingTransition: from a current State, activate the invoked Journey at its selected entry with `invokedFrom` set,
// suspending the source until the invoked Journey reaches one of its own JourneyExits.
import type { ModelEntryTransition } from "../../graph/model.js";
import type { UjgModel } from "../../model/model.js";
import { entryCandidates, entryTransitionInstruction, type MoveRule, type ScopeConstraint } from "../candidates.js";
import { containment, invokingSource, type Configuration, type JourneyOccurrence, type OccurrenceId } from "../configuration.js";

/** The CompositeState occurrences around the suspended stay of an invoked Journey's source. */
function retainedAround(configuration: Configuration, invoked: JourneyOccurrence): readonly OccurrenceId[] {
  const source = invokingSource(configuration, invoked);
  return Object.freeze(source ? containment(configuration, source.id).flatMap((item) => item.parentScope ?? []) : []);
}

function unsupportedReason(model: UjgModel, source: JourneyOccurrence, edge: ModelEntryTransition): string | undefined {
  if (edge.toEntry === undefined) return `${edge.id} at ${source.id}: InvokingTransition with EntrySelector is not supported`;
  if (model.condition.guards.has(edge.id)) return "guarded movement selection needs Condition resolution";
  if (model.effect.transitionEffects.has(edge.id)) return `${edge.id} at ${source.id}: InvokingTransition with Effect is not supported`;
  if (edge.command === undefined) return `${edge.id} at ${source.id}: an InvokingTransition without a Command is not supported`;
  return undefined;
}

export const invocationRule: MoveRule = {
  rule: "invocation",
  executable: true,
  candidates: (model, configuration) => entryCandidates(model, configuration, "invoking", "invocation", (source, edge) => unsupportedReason(model, source, edge)),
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
