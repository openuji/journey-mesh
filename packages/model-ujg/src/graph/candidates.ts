// What a configuration offers: one candidate for every way the Graph declares out of a current vertex. A candidate is
// structure only. Whether a movement is eligible, and whether a plan can execute it, is for others to say.
import type { Id } from "../modules/core.js";
import { allocationOrder, siblingOf, type Configuration, type JourneyOccurrence, type OccurrenceId } from "./configuration.js";
import { crossingsFrom, entryTransitionsFrom, type Crossing, type Direction } from "./edges.js";
import { collectionOf, type GraphModel, type ModelEntryTransition, type ModelTransition } from "./model.js";
import { entryAlternatives, expectedDestinations, type ConcreteStructure } from "./concrete.js";
import { memberKey, positionKey, stayOf, type ConcreteMember, type ConcretePosition, type ConcreteScope, type ScopedStay } from "./position.js";

export type CandidateRule = "transition" | "exit-continuation" | "composition" | "invocation" | "entry-transition" | "adjacent" | "state-collection";

/**
 * The concrete information a limited candidate waits for, as data: the members its destination is chosen among, or the
 * entry its selector selects. Only the Graph's own vocabulary names it; where it comes from is for others to say.
 */
export type Unknown =
  | Readonly<{ kind: "members"; collection: Id; scope: ConcreteScope }>
  | Readonly<{ kind: "selection"; selector: Id; source: ConcretePosition }>;

/** A movement the Graph offers in the current configuration. */
export type GraphCandidate = Readonly<{
  rule: CandidateRule;
  edge: Id;
  /**
   * The Journey occurrence that offers the movement. Its effects may land elsewhere: a CompositionTransition changes a
   * sibling, and an exit continuation changes the parent of the exited child.
   */
  source: OccurrenceId;
  /** The stay of the source the movement is taken from. */
  from: ScopedStay;
  /** The vertex the movement enters, when it enters one. */
  target?: Id;
  toEntry?: Id;
  /** For a CompositionTransition, the sibling Journey occurrence whose vertex it selects. */
  targetJourney?: OccurrenceId;
  /** For an exit continuation, the exited child it continues from. */
  child?: OccurrenceId;
  direction?: Direction;
  command?: Id;
  targetMember?: ConcreteMember;
  arrivals?: readonly ConcreteMember[];
  /** False for a structurally possible entry without supplied selection evidence. */
  established?: boolean;
  /** A required movement must happen before any other work: an exit continuation. */
  required: boolean;
  /** Why this Graph implementation cannot perform the movement, if it cannot. */
  limit?: string;
  /** What is missing, when concrete information is all that keeps the movement from being performed or established. */
  unknown?: Unknown;
}>;

/** What the offering occurrence and the edge determine by themselves. */
const offering = (source: JourneyOccurrence, from: ScopedStay, edge: ModelTransition | ModelEntryTransition) => ({
  edge: edge.id, source: source.id, from,
  ...(edge.toEntry ? { toEntry: edge.toEntry } : {}), ...(edge.command ? { command: edge.command } : {}), required: false
});

/** The children of the source's current CompositeState that have reached `exit`. */
const exitedChildren = (configuration: Configuration, source: JourneyOccurrence, exit: Id): readonly OccurrenceId[] =>
  (configuration.composites.get(source.vertexOccurrence)?.children ?? []).filter((id) => {
    const child = configuration.journeys.get(id)!;
    return child.status === "exited" && child.vertex === exit;
  });

function localCandidates({ model, configuration, structure }: CandidateContext, source: JourneyOccurrence, from: ScopedStay, { edge, to, direction, collection }: Crossing): readonly GraphCandidate[] {
  const offered = { ...offering(source, from, edge), target: to, ...(direction ? { direction } : {}) };
  const bases: readonly GraphCandidate[] = edge.fromExit !== undefined
    ? exitedChildren(configuration, source, edge.fromExit).map((child) => ({ ...offered, rule: "exit-continuation", child, required: true }))
    : [{ ...offered, rule: collection ? "state-collection" : direction ? "adjacent" : "transition" }];
  if (!collectionOf(model, to)) return bases;
  if (collection !== undefined && source.member === undefined) return bases.map((candidate) => ({ ...candidate, limit: `Source member of ${collection} is unknown` }));
  if (collection === undefined && source.vertex === to) return bases.map((candidate) => ({ ...candidate, ...(source.member ? { targetMember: Object.freeze({ ...source.member, scope: from.scope }) } : {}) }));
  const destinations = expectedDestinations(structure, from, edge.id, direction);
  if (destinations === undefined) {
    const unknown: Unknown = { kind: "members", collection: collectionOf(model, to)!.id, scope: from.scope };
    return bases.map((candidate) => ({ ...candidate, unknown, limit: `Concrete destination of ${edge.id}${direction ? ` (${direction})` : ""} is unknown` }));
  }
  return bases.flatMap((candidate) => destinations.map((targetMember) => ({ ...candidate, targetMember })));
}

function compositionCandidate(model: GraphModel, configuration: Configuration, source: JourneyOccurrence, from: ScopedStay, edge: ModelEntryTransition): GraphCandidate {
  const { journey, state } = model.entries.get(edge.toEntry!)!;
  const offered = { ...offering(source, from, edge), rule: "composition", target: state } as const;
  const sibling = siblingOf(configuration, source, journey);
  if (!sibling) return { ...offered, limit: `${journey} is not a direct sibling of ${source.journey} in its CompositeState` };
  const selecting = { ...offered, targetJourney: sibling.id };
  return sibling.status === "active" ? selecting : { ...selecting, limit: `the target sibling ${journey} is not active` };
}

const navigations = { invoking: "invocation", outgoing: "entry-transition" } as const;

function entryCandidates({ model, configuration, structure }: CandidateContext, source: JourneyOccurrence, from: ScopedStay, edge: ModelEntryTransition): readonly GraphCandidate[] {
  if (edge.kind === "composition") return [compositionCandidate(model, configuration, source, from, edge)];
  const offered = { ...offering(source, from, edge), rule: navigations[edge.kind] };
  if (edge.toEntry !== undefined) return [{ ...offered, target: model.entries.get(edge.toEntry)!.state }];
  const { entries, established, known } = entryAlternatives(model, structure, edge, from);
  const unselected = known ? {} : { unknown: { kind: "selection", selector: edge.entrySelector!, source: { scope: from.scope, vertex: from.vertex, ...(from.member === undefined ? {} : { member: from.member }) } } } as const;
  if (!entries.length) return [{ ...offered, ...unselected, limit: known ? `EntrySelector ${edge.entrySelector} resolved no entry` : `EntrySelector ${edge.entrySelector} destination is unknown` }];
  return entries.map((toEntry) => ({ ...offered, ...unselected, toEntry, target: model.entries.get(toEntry)!.state, established }));
}

/** What candidates are offered in: a configuration, with the concrete structure supplied for it, if any. */
export type CandidateContext = Readonly<{ model: GraphModel; configuration: Configuration; structure?: ConcreteStructure }>;

/** Everything the current vertex of an active occurrence offers. */
export function candidatesAt(context: CandidateContext, source: JourneyOccurrence): readonly GraphCandidate[] {
  const { model, configuration } = context;
  const from = stayOf(configuration, source);
  return [
    ...crossingsFrom(model, source.journey, source.vertex).flatMap((crossing) => localCandidates(context, source, from, crossing)),
    ...entryTransitionsFrom(model, source.vertex).flatMap((edge) => entryCandidates(context, source, from, edge))
  ];
}

/** What names a candidate of one configuration. Nothing else that a caller states about a candidate is read. */
const identity = ["rule", "edge", "source", "from", "targetMember", "toEntry", "arrivals", "direction", "child"] as const satisfies readonly (keyof GraphCandidate)[];
export type CandidateIdentity = Readonly<Pick<GraphCandidate, (typeof identity)[number]>>;

export const candidateRef = (candidate: CandidateIdentity): CandidateIdentity =>
  Object.fromEntries(identity.flatMap((name) => (candidate[name] === undefined ? [] : [[name, candidate[name]]]))) as CandidateIdentity;

export const candidateKey = ({ rule, edge, source, from, targetMember, toEntry, arrivals, direction, child }: CandidateIdentity): string =>
  [rule, source, from.vertexOccurrence, positionKey(from), edge, direction ?? "", child ?? "", memberKey(targetMember), toEntry ?? "",
    arrivals === undefined ? "" : JSON.stringify(arrivals.map(memberKey))].join("\u0000");

/** A candidate with its key, computed once. */
export type Keyed = Readonly<{ key: string; candidate: GraphCandidate }>;

/** Candidates in a stable order: by source occurrence, then edge, then direction, then identity. */
export function compareCandidates(left: Keyed, right: Keyed): number {
  return allocationOrder(left.candidate.source) - allocationOrder(right.candidate.source)
    || (left.candidate.edge < right.candidate.edge ? -1 : left.candidate.edge > right.candidate.edge ? 1 : 0)
    || (left.candidate.direction ?? "").localeCompare(right.candidate.direction ?? "")
    || left.key.localeCompare(right.key);
}
