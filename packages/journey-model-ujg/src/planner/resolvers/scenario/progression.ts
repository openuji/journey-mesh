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

/** A movement by Journey path, not by occurrence: a fresh occurrence of the same Journey is no new work. */
const edgeKey = (configuration: Configuration, candidate: Candidate) =>
  [journeyPath(configuration, candidate.source), candidate.rule, candidate.edge, candidate.direction ?? ""].join("\u0000");

const where = (configuration: Configuration, source: OccurrenceId) => `${journeyOccurrence(configuration, source).journey} (${source})`;

/**
 * Edge-once: within one Step, each edge a Journey path offers is taken at most once. A source occurrence with one
 * untaken candidate moves; with several, the branch is unresolved; with none, it owes nothing. Every optional move
 * uses up one of finitely many keys, so a walk under this policy is finite.
 */
export const edgeOnce: Progression = (configuration, offered, history) => {
  const taken = new Set(history.map((move) => edgeKey(move.before, move.candidate)));
  const bySource = new Map<OccurrenceId, Candidate[]>();
  for (const candidate of offered) bySource.set(candidate.source, [...bySource.get(candidate.source) ?? [], candidate]);
  const selected: Candidate[] = [];
  const omitted: string[] = [];
  for (const [source, candidates] of bySource) {
    const untaken = candidates.filter((candidate) => !taken.has(edgeKey(configuration, candidate)));
    omitted.push(...candidates.filter((candidate) => !untaken.includes(candidate)).map((candidate) => `${candidate.edge} at ${journeyPath(configuration, source)}: taken earlier in this Step`));
    if (untaken.length > 1) unsupported(`Unresolved branch at ${where(configuration, source)}: ${untaken.map((item) => item.edge).join(", ")}; a custom resolver can choose`);
    if (untaken.length === 1 && !untaken[0].supported) unsupported(`Blocked at ${where(configuration, source)}: ${untaken[0].edge}: ${untaken[0].reason ?? "unsupported movement"}`);
    selected.push(...untaken);
  }
  return Object.freeze({ selected, omitted });
};
