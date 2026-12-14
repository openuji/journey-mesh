// Planned coverage evidence that replay records for every resolver. It is what the compiler left aside, not what ran:
// a plan is not an exercise, and none of these categories counts as covered. Not-reached edges carry no reachability
// claim.
import { candidateKey } from "../graph/candidates.js";
import { journeyOccurrence, type Configuration } from "../graph/configuration.js";
import type { UjgModel } from "../model/model.js";
import { eligibilityOf, type EligibilityResult, type ExcludedCandidate } from "../modules/condition.js";
import type { Id } from "../modules/core.js";
import type { Candidate } from "./kernel.js";
import type { Checkpoint, ResolvedMove } from "./walk.js";

/** Discovered work whose Journey occurrence a movement removed. */
export type OmittedWork = Readonly<{
  edge: Id;
  source: string;
  journey: Id;
  /** The edge whose movement removed its occurrence. */
  cause: Id;
  reason: string;
}>;

/** Pre-move permission and Scenario eligibility already calculated by replay; never re-evaluated here. */
export type ScopeClassification = Readonly<{
  permittedKeys: ReadonlySet<string>;
  eligibility: EligibilityResult;
}>;

const structuralStatus = (candidate: Candidate) => candidate.supported ? "available" : `unsupported: ${candidate.reason}`;

const withSupport = (label: string, candidate: Candidate) =>
  candidate.supported ? label : `${label}; unsupported: ${candidate.reason}`;

function classifiedStatus(candidate: Candidate, classification: ScopeClassification): string {
  if (!classification.permittedKeys.has(candidateKey(candidate))) return withSupport("deferred", candidate);
  const classified = eligibilityOf(classification.eligibility, candidate);
  switch (classified?.status) {
    case "excluded":
    case "unresolved":
      return withSupport(`${classified.status}: ${classified.reason}`, candidate);
    case "eligible":
      return candidate.guard === undefined ? structuralStatus(candidate) : withSupport(`eligible (${classified.basis})`, candidate);
    case "conflicted":
      return withSupport("conflicted", candidate);
    default:
      return structuralStatus(candidate);
  }
}

/** Discovered work of the Journey occurrences a movement removed, captured before their removal. */
export function scopeLeftBy(move: ResolvedMove, offered: readonly Candidate[], classification?: ScopeClassification): OmittedWork[] {
  const removed = new Set(move.removed);
  return offered.filter((item) => item.source !== move.candidate.source && removed.has(item.source)).map((item) => ({
    edge: item.edge,
    source: item.source,
    journey: journeyOccurrence(move.before, item.source).journey,
    cause: move.candidate.edge,
    reason: `its scope was left (${classification ? classifiedStatus(item, classification) : structuralStatus(item)})`
  }));
}

/** Format one Scenario-excluded candidate without claiming an omitted alternative's guard is false. */
export function describeConditionExcluded(where: string, configuration: Configuration, item: ExcludedCandidate): string {
  const journey = journeyOccurrence(configuration, item.candidate.source).journey;
  const detail = item.kind === "set-alternative"
    ? `${item.reason} (guard ${item.candidate.guard} omitted as alternative)`
    : item.reason;
  return `${where}: ${item.candidate.edge} at ${journey} (${item.candidate.source}) excluded: ${detail}`;
}

/** Retention a checkpoint claims but observes by presence only. */
export const unverifiedRetention = (point: Checkpoint) => point.observations.filter((item) => item.continuity === "retained")
  .map((item) => `${item.journey} at ${item.vertex} (${item.occurrence}) at checkpoint ${point.index}: presence does not establish continuity`);

export const describeOmitted = (item: OmittedWork) => `${item.edge} at ${item.journey} (${item.source}) left by ${item.cause}: ${item.reason}`;

/** Graph edges the walks never offered: elsewhere in the Graph, with no claim that they are reachable. */
export function notReached(model: UjgModel, discovered: Iterable<Id>): Id[] {
  const seen = new Set(discovered);
  return [...model.graph.transitions.keys(), ...model.graph.entryTransitions.keys()].filter((edge) => !seen.has(edge)).sort();
}
