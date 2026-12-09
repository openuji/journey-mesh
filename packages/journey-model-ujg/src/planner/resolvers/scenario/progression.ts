// Progression policies of the Scenario resolver: which offered work a Step still owes, given what its walk has taken.
// They select alternatives at a source occurrence; ordering selected work between occurrences is scheduling.
import { unsupported } from "../../../document.js";
import type { Id } from "../../../model/model.js";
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

/** A bidirectional crossing that directly entered a live vertex occurrence in the current Step. */
export type IncomingCrossing = Readonly<{ edge: Id; direction: NonNullable<Candidate["direction"]> }>;

const where = (configuration: Configuration, source: OccurrenceId) => `${journeyOccurrence(configuration, source).journey} (${source})`;

/**
 * For each live vertex occurrence currently in `configuration`, the bidirectional crossing (edge and direction) that
 * directly entered that exact vertex occurrence in this Step. Sibling moves leave the vertex occurrence unchanged and
 * preserve its incoming crossing; leaving, replacing or re-entering allocates a fresh vertex occurrence with none.
 */
export function incomingCrossings(
  configuration: Configuration,
  history: readonly TakenMove[]
): ReadonlyMap<OccurrenceId, IncomingCrossing> {
  const incoming = new Map<OccurrenceId, IncomingCrossing>();
  for (let index = 0; index < history.length; index++) {
    const { candidate } = history[index]!;
    if (candidate.direction === undefined) continue;
    const after = history[index + 1]?.before ?? configuration;
    const entered = after.journeys.get(candidate.source);
    if (!entered) continue;
    const current = configuration.journeys.get(candidate.source);
    if (current?.vertexOccurrence === entered.vertexOccurrence) {
      incoming.set(entered.vertexOccurrence, { edge: candidate.edge, direction: candidate.direction });
    }
  }
  return incoming;
}

function withoutImmediateReverse(
  configuration: Configuration,
  vertex: OccurrenceId,
  candidates: readonly Candidate[],
  incoming: ReadonlyMap<OccurrenceId, IncomingCrossing>,
  omitted: string[]
): Candidate[] {
  const entered = incoming.get(vertex);
  if (!entered) return [...candidates];
  const remaining: Candidate[] = [];
  for (const candidate of candidates) {
    if (candidate.direction !== undefined && candidate.edge === entered.edge && candidate.direction !== entered.direction) {
      omitted.push(`${candidate.edge} (${candidate.direction}) at ${journeyPath(configuration, candidate.source)}: immediate reverse of incoming crossing`);
    } else {
      remaining.push(candidate);
    }
  }
  return remaining;
}

function selectSingle(
  configuration: Configuration,
  source: OccurrenceId,
  candidates: readonly Candidate[],
  unresolvedReasons: ReadonlyMap<string, string> | undefined
): Candidate {
  if (candidates.length > 1) unsupported(`Unresolved branch at ${where(configuration, source)}: ${candidates.map((item) => item.edge).join(", ")}; a custom resolver can choose`);
  const only = candidates[0]!;
  const unresolved = unresolvedReasons?.get(candidateKey(only));
  if (unresolved !== undefined) unsupported(`Blocked at ${where(configuration, source)}: ${only.edge}: ${unresolved}`);
  if (!only.supported) unsupported(`Blocked at ${where(configuration, source)}: ${only.edge}: ${only.reason ?? "unsupported movement"}`);
  return only;
}

/**
 * Occurrence-once, the Scenario resolver's default progression: each live source vertex occurrence makes at most one
 * optional decision in a Step. An undecided one excludes only the immediate opposite-direction crossing of the same
 * bidirectional edge that directly entered that exact vertex occurrence in this Step (recorded in `omitted`), then
 * moves when one candidate remains; with several, the branch is unresolved; a decided one owes nothing; entering a
 * vertex again is a fresh occurrence that decides again.
 *
 * This is one test realization of an experience, not a semantic rule of UJG: nothing in the Graph or the Scenario says
 * a source owes one movement or forbids reversing an AdjacentTransition. Known limitations, each left to a custom
 * resolver: a retained source is used once, so repeated navigation from it is recorded as omitted; competing
 * alternatives at one source are an unresolved branch; a CompositionTransition to an already-current target uses up its
 * source's decision; and a Step that returns to a resolution state it already had, such as a form saving back to the
 * list it was opened from, fails as a cycle.
 */
export const occurrenceOnce: Progression = (configuration, offered, history, unresolvedReasons) => {
  const decided = new Set(history.filter((move) => !move.required).map((move) => move.candidate.sourceVertex));
  const incoming = incomingCrossings(configuration, history);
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
    const remaining = withoutImmediateReverse(configuration, vertex, candidates, incoming, omitted);
    if (remaining.length) selected.push(selectSingle(configuration, source, remaining, unresolvedReasons));
  }
  return Object.freeze({ selected, omitted });
};
