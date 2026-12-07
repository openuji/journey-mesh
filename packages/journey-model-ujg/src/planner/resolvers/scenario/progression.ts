// Progression policies of the Scenario resolver: which offered work a Step still owes, given what its walk has taken.
// They select alternatives at a source occurrence; ordering selected work between occurrences is scheduling.
import { unsupported } from "../../../document.js";
import type { Candidate } from "../../../semantics/candidates.js";
import { journeyOccurrence, journeyPath, type Configuration, type OccurrenceId } from "../../../semantics/configuration.js";

/** A movement the walk has taken, with the configuration it was taken in. */
export type TakenMove = Readonly<{ candidate: Candidate; before: Configuration; required: boolean }>;

/** Offered work a progression leaves aside, and why; never counted as covered. */
export type Progress = Readonly<{ selected: readonly Candidate[]; omitted: readonly string[] }>;

export type Progression = (configuration: Configuration, offered: readonly Candidate[], history: readonly TakenMove[]) => Progress;

const where = (configuration: Configuration, source: OccurrenceId) => `${journeyOccurrence(configuration, source).journey} (${source})`;

/** A configuration by Journey path, with whether each current vertex occurrence has decided: identities are no progress. */
const signature = (configuration: Configuration, decided: ReadonlySet<OccurrenceId>) => [...configuration.journeys.values()]
  .map((item) => `${journeyPath(configuration, item.id)}=${item.vertex}:${item.entry}:${item.status}:${decided.has(item.vertexOccurrence) ? "decided" : "open"}`)
  .sort().join("\n");

/** The configurations the walk decided in, and the vertex occurrences that decided. */
function decisions(history: readonly TakenMove[]) {
  const decided = new Set<OccurrenceId>();
  const seen = new Set<string>();
  for (const move of history.filter((item) => !item.required)) {
    seen.add(signature(move.before, decided));
    decided.add(move.candidate.sourceVertex);
  }
  return { decided, seen };
}

/**
 * Occurrence-once: each live source vertex occurrence makes at most one optional decision in a Step. An undecided one
 * with one candidate moves; with several, the branch is unresolved; a decided one owes nothing. Entering a vertex again
 * is a new occurrence that decides again, so a return to a configuration the Step already decided in is a cycle and
 * fails: this policy cannot tell an intended revisit from a loop.
 */
export const occurrenceOnce: Progression = (configuration, offered, history) => {
  const { decided, seen } = decisions(history);
  if (seen.has(signature(configuration, decided))) {
    const last = history.at(-1)!;
    unsupported(`Cycle: ${last.candidate.edge} at ${where(last.before, last.candidate.source)} returns to a configuration this Step already had; a custom resolver can revisit intentionally`);
  }
  const byVertex = new Map<OccurrenceId, Candidate[]>();
  for (const candidate of offered) byVertex.set(candidate.sourceVertex, [...byVertex.get(candidate.sourceVertex) ?? [], candidate]);
  const selected: Candidate[] = [];
  const omitted: string[] = [];
  for (const [vertex, candidates] of byVertex) {
    const { source } = candidates[0];
    if (decided.has(vertex)) {
      const state = journeyOccurrence(configuration, source).vertex;
      omitted.push(...candidates.map((candidate) => `${candidate.edge} at ${journeyPath(configuration, source)}: ${state} decided earlier in this Step`));
      continue;
    }
    if (candidates.length > 1) unsupported(`Unresolved branch at ${where(configuration, source)}: ${candidates.map((item) => item.edge).join(", ")}; a custom resolver can choose`);
    if (!candidates[0].supported) unsupported(`Blocked at ${where(configuration, source)}: ${candidates[0].edge}: ${candidates[0].reason ?? "unsupported movement"}`);
    selected.push(candidates[0]);
  }
  return Object.freeze({ selected, omitted });
};
