// What a configuration offers: one candidate for every way the Graph declares out of a current vertex. A candidate is
// structure only. Whether a movement is eligible, and whether a plan can execute it, is for others to say.
import type { Id } from "../modules/core.js";
import { allocationOrder, siblingOf, type Configuration, type JourneyOccurrence, type OccurrenceId } from "./configuration.js";
import { crossingsFrom, entryTransitionsFrom, type Crossing, type Direction } from "./edges.js";
import { collectionOf, type GraphModel, type ModelEntryTransition, type ModelTransition } from "./model.js";
import { expectedDestinations, memberKey, entryAlternatives, positionOf, type ConcreteMember } from "./concrete.js";

export type CandidateRule = "transition" | "exit-continuation" | "composition" | "invocation" | "entry-transition" | "adjacent" | "state-collection";

/** A movement the Graph offers in the current configuration. */
export type GraphCandidate = Readonly<{
  rule: CandidateRule;
  edge: Id;
  /**
   * The Journey occurrence that offers the movement. Its effects may land elsewhere: a CompositionTransition changes a
   * sibling, and an exit continuation changes the parent of the exited child.
   */
  source: OccurrenceId;
  sourceVertex: OccurrenceId;
  /** The vertex the movement enters, when it enters one. */
  target?: Id;
  toEntry?: Id;
  /** For a CompositionTransition, the sibling Journey occurrence whose vertex it selects. */
  targetJourney?: OccurrenceId;
  /** For an exit continuation, the exited child it continues from. */
  child?: OccurrenceId;
  direction?: Direction;
  command?: Id;
  sourceMember?: ConcreteMember;
  targetMember?: ConcreteMember;
  arrivals?: readonly ConcreteMember[];
  /** False for a structurally possible entry without supplied selection evidence. */
  established?: boolean;
  /** A required movement must happen before any other work: an exit continuation. */
  required: boolean;
  /** Why this Graph implementation cannot perform the movement, if it cannot. */
  limit?: string;
}>;

/** What the offering occurrence and the edge determine by themselves. */
const offering = (source: JourneyOccurrence, edge: ModelTransition | ModelEntryTransition) => ({
  edge: edge.id, source: source.id, sourceVertex: source.vertexOccurrence,
  ...(source.member ? { sourceMember: source.member } : {}),
  ...(edge.toEntry ? { toEntry: edge.toEntry } : {}), ...(edge.command ? { command: edge.command } : {}), required: false
});

/** The children of the source's current CompositeState that have reached `exit`. */
const exitedChildren = (configuration: Configuration, source: JourneyOccurrence, exit: Id): readonly OccurrenceId[] =>
  (configuration.composites.get(source.vertexOccurrence)?.children ?? []).filter((id) => {
    const child = configuration.journeys.get(id)!;
    return child.status === "exited" && child.vertex === exit;
  });

function localCandidates(model: GraphModel, configuration: Configuration, source: JourneyOccurrence, { edge, to, direction, collection }: Crossing): readonly GraphCandidate[] {
  const offered = { ...offering(source, edge), target: to, ...(direction ? { direction } : {}) };
  const bases: readonly GraphCandidate[] = edge.fromExit !== undefined
    ? exitedChildren(configuration, source, edge.fromExit).map((child) => ({ ...offered, rule: "exit-continuation", child, required: true }))
    : [{ ...offered, rule: collection ? "state-collection" : direction ? "adjacent" : "transition" }];
  if (!collectionOf(model, to)) return bases;
  if (collection !== undefined && source.member === undefined) return bases.map((candidate) => ({ ...candidate, limit: `Source member of ${collection} is unknown` }));
  if (collection === undefined && source.vertex === to) return bases.map((candidate) => ({ ...candidate, ...(source.member ? { targetMember: source.member } : {}) }));
  const destinations = expectedDestinations(configuration, source, edge.id, direction);
  if (destinations === undefined) return bases.map((candidate) => ({ ...candidate, limit: `Concrete destination of ${edge.id}${direction ? ` (${direction})` : ""} is unknown` }));
  return bases.flatMap((candidate) => destinations.map((targetMember) => ({ ...candidate, targetMember })));
}

function compositionCandidate(model: GraphModel, configuration: Configuration, source: JourneyOccurrence, edge: ModelEntryTransition): GraphCandidate {
  const { journey, state } = model.entries.get(edge.toEntry!)!;
  const offered = { ...offering(source, edge), rule: "composition", target: state } as const;
  const sibling = siblingOf(configuration, source, journey);
  if (!sibling) return { ...offered, limit: `${journey} is not a direct sibling of ${source.journey} in its CompositeState` };
  const selecting = { ...offered, targetJourney: sibling.id };
  return sibling.status === "active" ? selecting : { ...selecting, limit: `the target sibling ${journey} is not active` };
}

const navigations = { invoking: "invocation", outgoing: "entry-transition" } as const;

function entryCandidates(model: GraphModel, configuration: Configuration, source: JourneyOccurrence, edge: ModelEntryTransition): readonly GraphCandidate[] {
  if (edge.kind === "composition") return [compositionCandidate(model, configuration, source, edge)];
  const offered = { ...offering(source, edge), rule: navigations[edge.kind] };
  if (edge.toEntry !== undefined) return [{ ...offered, target: model.entries.get(edge.toEntry)!.state }];
  const { entries, established, known } = entryAlternatives(model, configuration.structure, edge, positionOf(configuration, source));
  if (!entries.length) return [{ ...offered, limit: known ? `EntrySelector ${edge.entrySelector} resolved no entry` : `EntrySelector ${edge.entrySelector} destination is unknown` }];
  return entries.map((toEntry) => ({ ...offered, toEntry, target: model.entries.get(toEntry)!.state, established }));
}

/** Everything the current vertex of an active occurrence offers. */
export const candidatesAt = (model: GraphModel, configuration: Configuration, source: JourneyOccurrence): readonly GraphCandidate[] => [
  ...crossingsFrom(model, source.journey, source.vertex).flatMap((crossing) => localCandidates(model, configuration, source, crossing)),
  ...entryTransitionsFrom(model, source.vertex).flatMap((edge) => entryCandidates(model, configuration, source, edge))
];

/** Candidates in a stable order: by source occurrence, then edge, then direction. */
export function compareCandidates(left: GraphCandidate, right: GraphCandidate): number {
  return allocationOrder(left.source) - allocationOrder(right.source)
    || (left.edge < right.edge ? -1 : left.edge > right.edge ? 1 : 0)
    || (left.direction ?? "").localeCompare(right.direction ?? "")
    || candidateKey(left).localeCompare(candidateKey(right));
}

export type CandidateIdentity = Readonly<Pick<GraphCandidate, "rule" | "edge" | "source" | "sourceVertex" | "sourceMember" | "targetMember" | "toEntry" | "arrivals" | "direction" | "child">>;

export const candidateKey = (candidate: CandidateIdentity) => [candidate.rule, candidate.source, candidate.sourceVertex, candidate.edge, candidate.direction ?? "", candidate.child ?? "", memberKey(candidate.sourceMember), memberKey(candidate.targetMember), candidate.toEntry ?? "", candidate.arrivals === undefined ? "" : JSON.stringify(candidate.arrivals.map(memberKey))].join("\u0000");
