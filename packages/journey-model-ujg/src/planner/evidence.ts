// Planned coverage evidence that replay records for every resolver. It is what the compiler left aside, not what ran:
// a plan is not an exercise, and none of these categories counts as covered. Not-reached edges carry no reachability
// claim.
import type { Id, UjgModel } from "../model/model.js";
import type { Candidate } from "../semantics/candidates.js";
import { journeyOccurrence, type Configuration } from "../semantics/configuration.js";
import { candidates } from "../semantics/kernel.js";
import type { Checkpoint } from "../semantics/walk.js";

/** Discovered work whose Journey occurrence a movement removed. */
export type OmittedWork = Readonly<{
  edge: Id;
  source: string;
  journey: Id;
  /** The edge whose movement removed its occurrence. */
  cause: Id;
  reason: string;
}>;

const status = (candidate: Candidate) => candidate.supported ? "available" : `unsupported: ${candidate.reason}`;

/** Discovered work of the Journey occurrences a movement removed, captured before their removal. */
export function scopeLeftBy(model: UjgModel, before: Configuration, after: Configuration, cause: Candidate): OmittedWork[] {
  const removed = new Set([...before.journeys.keys()].filter((id) => !after.journeys.has(id)));
  return candidates(model, before).filter((item) => item.source !== cause.source && removed.has(item.source)).map((item) => ({
    edge: item.edge, source: item.source, journey: journeyOccurrence(before, item.source).journey, cause: cause.edge, reason: `its scope was left (${status(item)})`
  }));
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
