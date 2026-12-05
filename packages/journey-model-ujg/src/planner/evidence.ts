// Planned coverage evidence of one walk. It is what the compiler selected and left aside, not what ran: a plan is not
// an exercise, and none of these categories counts as covered. Not-reached edges carry no reachability claim.
import type { JourneySourceReferences } from "@openuji/journey-execution-model";

import type { Id, UjgModel } from "../model/model.js";
import { candidateKey, type Candidate } from "../semantics/candidates.js";
import { journeyOccurrence, type Configuration } from "../semantics/configuration.js";
import { candidates } from "../semantics/kernel.js";
import type { Checkpoint } from "../semantics/walk.js";
import type { Endpoint, Schedule } from "./schedule.js";

export type OmittedWork = Readonly<{
  category: "not-selected" | "scope-left";
  edge: Id;
  source: string;
  journey: Id;
  /** For scope-left work, the edge whose movement removed its occurrence. */
  cause?: Id;
  reason: string;
}>;

export type WalkEvidence = Readonly<{
  policy: string;
  endpoint: Endpoint;
  /** Planned selected edges, in order. */
  planned: readonly Id[];
  omitted: readonly OmittedWork[];
  /** Retention claims that checkpoints observe by presence only. */
  unverified: readonly string[];
  /** Every edge offered as a candidate somewhere along the walk. */
  discovered: readonly Id[];
}>;

const status = (candidate: Candidate) => candidate.supported ? "available" : `unsupported: ${candidate.reason}`;

function omitted(configuration: Configuration, candidate: Candidate, category: OmittedWork["category"], cause?: Id): OmittedWork {
  const reason = category === "not-selected" ? `not selected by the policy (${status(candidate)})` : `its scope was left (${status(candidate)})`;
  return { category, edge: candidate.edge, source: candidate.source, journey: journeyOccurrence(configuration, candidate.source).journey, ...(cause ? { cause } : {}), reason };
}

/** Discovered work of the Journey occurrences a movement removed, captured before their removal. */
export function scopeLeftBy(model: UjgModel, before: Configuration, after: Configuration, cause: Candidate): { item: Candidate; entry: OmittedWork }[] {
  const removed = new Set([...before.journeys.keys()].filter((id) => !after.journeys.has(id)));
  return candidates(model, before).filter((item) => removed.has(item.source)).map((item) => ({ item, entry: omitted(before, item, "scope-left", cause.edge) }));
}

/** Retention a checkpoint claims but observes by presence only. */
export const unverifiedRetention = (point: Checkpoint) => point.observations.filter((item) => item.continuity === "retained")
  .map((item) => `${item.journey} at ${item.vertex} (${item.occurrence}) at checkpoint ${point.index}: presence does not establish continuity`);

export const describeOmitted = (item: OmittedWork) => `${item.edge} at ${item.journey} (${item.source})${item.cause ? ` left by ${item.cause}` : ""}: ${item.reason}`;

export function walkEvidence(model: UjgModel, start: Configuration, scheduled: Schedule, checkpoints: readonly Checkpoint[]): WalkEvidence {
  const plannedKeys = new Set(scheduled.moves.map((move) => candidateKey(move.candidate)));
  const scopeLeft = scheduled.moves.flatMap((move) => scopeLeftBy(model, move.before, move.after, move.candidate));
  const left = new Set(scopeLeft.map(({ item }) => candidateKey(item)));
  const notSelected = scheduled.notSelected.filter((item) => !plannedKeys.has(candidateKey(item)) && !left.has(candidateKey(item)));
  const configurations = [start, ...scheduled.moves.map((move) => move.after)];
  return Object.freeze({
    policy: scheduled.policy, endpoint: scheduled.endpoint,
    planned: scheduled.moves.map((move) => move.candidate.edge),
    omitted: [...notSelected.map((item) => omitted(configurationOf(scheduled, start, item), item, "not-selected")), ...scopeLeft.map(({ entry }) => entry)],
    unverified: checkpoints.flatMap(unverifiedRetention),
    discovered: [...new Set(configurations.flatMap((configuration) => candidates(model, configuration).map((item) => item.edge)))].sort()
  });
}

/** A configuration in which a not-selected candidate's source still exists. */
const configurationOf = (scheduled: Schedule, start: Configuration, candidate: Candidate) =>
  [start, ...scheduled.moves.map((move) => move.after)].find((configuration) => configuration.journeys.has(candidate.source))!;

/** Graph edges the walks never offered: elsewhere in the Graph, with no claim that they are reachable. */
export function notReached(model: UjgModel, discovered: Iterable<Id>): Id[] {
  const seen = new Set(discovered);
  return [...model.transitions.keys(), ...model.entryTransitions.keys()].filter((edge) => !seen.has(edge)).sort();
}

/** The evidence as plan provenance: string values and string arrays only. */
export function evidenceReferences(evidence: WalkEvidence): JourneySourceReferences {
  const describe = describeOmitted;
  return {
    schedulePolicy: evidence.policy, endpoint: evidence.endpoint, plannedEdges: evidence.planned,
    notSelected: evidence.omitted.filter((item) => item.category === "not-selected").map(describe),
    scopeLeft: evidence.omitted.filter((item) => item.category === "scope-left").map(describe),
    unverifiedRetention: evidence.unverified
  };
}
