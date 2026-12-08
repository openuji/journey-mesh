// Progression policies of the Scenario resolver: which offered work a Step still owes, given what its walk has taken.
// They select alternatives at a source occurrence; ordering selected work between occurrences is scheduling.
import { unsupported } from "../../../document.js";
import { candidateKey, type Candidate } from "../../../semantics/candidates.js";
import { journeyOccurrence, journeyPath, type Configuration, type OccurrenceId } from "../../../semantics/configuration.js";

/** A movement the walk has taken, with the configuration it was taken in. */
export type TakenMove = Readonly<{ candidate: Candidate; before: Configuration; required: boolean }>;

/** Offered work a progression leaves aside, and why; never counted as covered. */
export type Progress = Readonly<{ selected: readonly Candidate[]; omitted: readonly string[] }>;

export type Progression = (
  configuration: Configuration,
  offered: readonly Candidate[],
  history: readonly TakenMove[],
  unresolvedReasons?: ReadonlyMap<string, string>
) => Progress;

const where = (configuration: Configuration, source: OccurrenceId) => `${journeyOccurrence(configuration, source).journey} (${source})`;

/**
 * Occurrence-once, the Scenario resolver's default progression: each live source vertex occurrence makes at most one
 * optional decision in a Step. An undecided one with one candidate moves; with several, the branch is unresolved; a
 * decided one owes nothing; entering a vertex again is a new occurrence that decides again.
 *
 * This is one test realization of an experience, not a semantic rule of UJG: nothing in the Graph or the Scenario says
 * a source owes one movement. Known limitations, each left to a custom resolver: a retained source is used once, so
 * repeated navigation from it is recorded as omitted; competing alternatives at one source are an unresolved branch;
 * a CompositionTransition to an already-current target uses up its source's decision; and a Step that returns to a
 * resolution state it already had, such as a form saving back to the list it was opened from, fails as a cycle.
 */
export const occurrenceOnce: Progression = (configuration, offered, history, unresolvedReasons) => {
  const decided = new Set(history.filter((move) => !move.required).map((move) => move.candidate.sourceVertex));
  const byVertex = new Map<OccurrenceId, Candidate[]>();
  for (const candidate of offered) byVertex.set(candidate.sourceVertex, [...byVertex.get(candidate.sourceVertex) ?? [], candidate]);
  const selected: Candidate[] = [];
  const omitted: string[] = [];
  for (const [vertex, candidates] of byVertex) {
    const { source } = candidates[0]!;
    if (decided.has(vertex)) {
      const state = journeyOccurrence(configuration, source).vertex;
      omitted.push(...candidates.map((candidate) => `${candidate.edge} at ${journeyPath(configuration, source)}: ${state} decided earlier in this Step`));
      continue;
    }
    if (candidates.length > 1) unsupported(`Unresolved branch at ${where(configuration, source)}: ${candidates.map((item) => item.edge).join(", ")}; a custom resolver can choose`);
    const only = candidates[0]!;
    const unresolved = unresolvedReasons?.get(candidateKey(only));
    if (unresolved !== undefined) unsupported(`Blocked at ${where(configuration, source)}: ${only.edge}: ${unresolved}`);
    if (!only.supported) unsupported(`Blocked at ${where(configuration, source)}: ${only.edge}: ${only.reason ?? "unsupported movement"}`);
    selected.push(only);
  }
  return Object.freeze({ selected, omitted });
};
