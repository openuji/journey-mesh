// OutgoingTransition: from a current State, navigate through a fixed JourneyEntry without implying a return. Binding
// restriction (Stage 9), not a general reading of Graph: the whole enclosing root scope of the source is left and the
// destination entry activates as a fresh root Journey occurrence. Leaving an active invocation would cancel it (D10).
import type { ModelEntryTransition, UjgModel } from "../../model/model.js";
import { entryCandidates, entryTransitionInstruction, type ExecutableMoveRule } from "../candidates.js";
import { ancestry, nestedIn, type Configuration, type JourneyOccurrence, type OccurrenceId } from "../configuration.js";
import { subtree } from "../footprint.js";
import { activateRoot, removeJourney, removeNested } from "../scope.js";

/** The outermost occurrence of the source's ancestry, and the active invocation the source lies in, if any. */
function enclosing(configuration: Configuration, source: OccurrenceId) {
  const chain = ancestry(configuration, source);
  return { root: chain.at(-1)!, invoked: chain.find((item) => item.invokedFrom !== undefined) };
}

/** The Journey occurrences a departure removes: its root scope, a root Journey or an unowned root CompositeState, and any invocation it lies in. */
function departingJourneys(configuration: Configuration, source: OccurrenceId): OccurrenceId[] {
  const { root, invoked } = enclosing(configuration, source);
  const scope = root.parentScope === undefined ? subtree(configuration, root) : nestedIn(configuration, root.parentScope).journeys;
  return invoked ? [...scope, ...subtree(configuration, invoked)] : scope;
}

function unsupportedReason(model: UjgModel, configuration: Configuration, source: JourneyOccurrence, edge: ModelEntryTransition): string | undefined {
  const at = `${edge.id} at ${source.id}`;
  if (edge.toEntry === undefined) return `${at}: OutgoingTransition with EntrySelector is not supported`;
  if (edge.command === undefined) return `${at}: an OutgoingTransition without a Command is not supported`;
  const { root, invoked } = enclosing(configuration, source.id);
  if (invoked) return `${at}: leaving active invocation ${invoked.invokedFrom!.edge} (${invoked.id}) would cancel it; invocation cancellation is not supported`;
  const destination = model.entries.get(edge.toEntry)!.journey;
  const reentered = root.parentScope === undefined ? root.id : undefined;
  const existing = [...configuration.journeys.values()].find((item) => item.journey === destination && item.id !== reentered);
  if (existing) return `${at}: ${destination} already has occurrence ${existing.id}; only a fresh root occurrence or re-entry of the departed root Journey is supported`;
  return undefined;
}

export const outgoingRule: ExecutableMoveRule = {
  rule: "entry-transition",
  executable: true,
  candidates: (model, configuration) =>
    entryCandidates(model, configuration, "outgoing", "entry-transition", (source, edge) => unsupportedReason(model, configuration, source, edge)),
  footprint: (_model, configuration, candidate) => ({
    reads: new Set([candidate.source]),
    writes: new Set(departingJourneys(configuration, candidate.source))
  }),
  /** Leaves the whole root scope, then enters the destination as a fresh root Journey occurrence. */
  apply(model, configuration, candidate) {
    const { root } = enclosing(configuration, candidate.source);
    const left = root.parentScope === undefined ? removeJourney(configuration, root.id) : removeNested(configuration, root.parentScope);
    return activateRoot(model, left, candidate.toEntry!).configuration;
  },
  instruction: entryTransitionInstruction
};
