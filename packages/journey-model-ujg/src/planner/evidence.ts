// Planned coverage evidence that replay records for every resolver. It is what the compiler left aside, not what ran:
// a plan is not an exercise, and none of these categories counts as covered. Not-reached edges carry no reachability
// claim.
import type { Id, UjgModel } from "../model/model.js";
import { candidateKey, type Candidate } from "../semantics/candidates.js";
import { journeyOccurrence, type Configuration } from "../semantics/configuration.js";
import type { Checkpoint } from "../semantics/walk.js";
import type { EligibilityResult, ExcludedCandidate } from "./conditions.js";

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
  const key = candidateKey(candidate);
  if (!classification.permittedKeys.has(key)) return withSupport("deferred", candidate);
  const excluded = classification.eligibility.excluded.find((item) => candidateKey(item.candidate) === key);
  if (excluded) return withSupport(`excluded: ${excluded.reason}`, candidate);
  const unresolved = classification.eligibility.unresolved.find((item) => candidateKey(item.candidate) === key);
  if (unresolved) return withSupport(`unresolved: ${unresolved.reason}`, candidate);
  const eligible = classification.eligibility.eligible.find((item) => candidateKey(item.candidate) === key);
  if (eligible) {
    if (candidate.guard === undefined) return structuralStatus(candidate);
    return withSupport(`eligible (${eligible.basis})`, candidate);
  }
  if (classification.eligibility.conflicted.some((item) => candidateKey(item) === key)) {
    return withSupport("conflicted", candidate);
  }
  return structuralStatus(candidate);
}

/** Discovered work of the Journey occurrences a movement removed, captured before their removal. */
export function scopeLeftBy(
  before: Configuration,
  after: Configuration,
  cause: Candidate,
  offered: readonly Candidate[],
  classification?: ScopeClassification
): OmittedWork[] {
  const removed = new Set([...before.journeys.keys()].filter((id) => !after.journeys.has(id)));
  return offered.filter((item) => item.source !== cause.source && removed.has(item.source)).map((item) => ({
    edge: item.edge,
    source: item.source,
    journey: journeyOccurrence(before, item.source).journey,
    cause: cause.edge,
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
  return [...model.transitions.keys(), ...model.entryTransitions.keys()].filter((edge) => !seen.has(edge)).sort();
}
