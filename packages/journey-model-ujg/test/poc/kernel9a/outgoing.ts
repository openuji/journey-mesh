// Kernel-style Stage 9a baseline: rules/outgoing.ts extended in the current rule style, as an implementer following
// tmp/stage9a.md §5–§8 would. Departure from inside an invoked Journey is supported and leaves both sides; the one
// departure calculation (§8) is exported so the kernel's protection and D10 check reuse it. Stage 9a changes are
// marked "9a".
import type { ModelEntryTransition, UjgModel } from "../../../src/model/model.js";
import { entryCandidates, entryTransitionInstruction, type ExecutableMoveRule } from "../../../src/semantics/candidates.js";
import { ancestry, nestedIn, type Configuration, type JourneyOccurrence, type OccurrenceId } from "../../../src/semantics/configuration.js";
import { subtree } from "../../../src/semantics/footprint.js";
import { activateRoot, removeJourney, removeNested } from "../../../src/semantics/scope.js";

/**
 * The one departure calculation: the outermost occurrence of the source's ancestry, the active invocation the source
 * lies in, and the Journey occurrences the departure removes (its root scope and that invocation).
 */
export function departure(configuration: Configuration, source: OccurrenceId) {
  const chain = ancestry(configuration, source);
  const root = chain.at(-1)!;
  const invoked = chain.find((item) => item.invokedFrom !== undefined);
  const scope = root.parentScope === undefined ? subtree(configuration, root) : nestedIn(configuration, root.parentScope).journeys;
  return { root, invoked, journeys: invoked ? [...scope, ...subtree(configuration, invoked)] : scope };
}

function unsupportedReason(model: UjgModel, configuration: Configuration, source: JourneyOccurrence, edge: ModelEntryTransition): string | undefined {
  const at = `${edge.id} at ${source.id}`;
  if (edge.toEntry === undefined) return `${at}: OutgoingTransition with EntrySelector is not supported`;
  if (edge.command === undefined) return `${at}: an OutgoingTransition without a Command is not supported`;
  const { root, invoked } = departure(configuration, source.id);
  const destination = model.entries.get(edge.toEntry)!.journey;
  // 9a: either departed root Journey, the retained source's root or the invoked Journey, may be re-entered (§6).
  const reentered = new Set([...(root.parentScope === undefined ? [root.id] : []), ...(invoked ? [invoked.id] : [])]);
  const existing = [...configuration.journeys.values()].find((item) => item.journey === destination && !reentered.has(item.id));
  if (existing) return `${at}: ${destination} already has occurrence ${existing.id}; only a fresh root occurrence or re-entry of a departed root Journey is supported`;
  return undefined;
}

export const outgoingRule: ExecutableMoveRule = {
  rule: "entry-transition",
  executable: true,
  candidates: (model, configuration) =>
    entryCandidates(model, configuration, "outgoing", "entry-transition", (source, edge) => unsupportedReason(model, configuration, source, edge)),
  footprint: (_model, configuration, candidate) => ({
    reads: new Set([candidate.source]),
    writes: new Set(departure(configuration, candidate.source).journeys)
  }),
  /** Leaves the whole root scope and any invocation the source lies in, then enters the destination as a fresh root. */
  apply(model, configuration, candidate) {
    const { root, invoked } = departure(configuration, candidate.source);
    const left = root.parentScope === undefined ? removeJourney(configuration, root.id) : removeNested(configuration, root.parentScope);
    // 9a: the invoked Journey occurrence and its nested scopes leave with the retained source's root scope (§5).
    const cancelled = invoked ? removeJourney(left, invoked.id) : left;
    return activateRoot(model, cancelled, candidate.toEntry!).configuration;
  },
  instruction: entryTransitionInstruction
};
