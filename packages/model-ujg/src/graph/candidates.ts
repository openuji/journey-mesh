// What a configuration offers: one candidate for every way the Graph declares out of a current vertex. A candidate is
// structure only. Whether a movement is eligible, and whether a plan can execute it, is for others to say.
import type { Id } from "../modules/core.js";
import { allocationOrder, siblingOf, type Configuration, type JourneyOccurrence, type OccurrenceId } from "./configuration.js";
import { crossingsFrom, entryTransitionsFrom, type Crossing, type Direction } from "./edges.js";
import type { GraphModel, ModelEntryTransition, ModelTransition } from "./model.js";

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
  /** A required movement must happen before any other work: an exit continuation. */
  required: boolean;
  /** Why this Graph implementation cannot perform the movement, if it cannot. */
  limit?: string;
}>;

/** What the offering occurrence and the edge determine by themselves. */
const offering = (source: JourneyOccurrence, edge: ModelTransition | ModelEntryTransition) => ({
  edge: edge.id, source: source.id, sourceVertex: source.vertexOccurrence,
  ...(edge.toEntry ? { toEntry: edge.toEntry } : {}), ...(edge.command ? { command: edge.command } : {}), required: false
});

/** The children of the source's current CompositeState that have reached `exit`. */
const exitedChildren = (configuration: Configuration, source: JourneyOccurrence, exit: Id): readonly OccurrenceId[] =>
  (configuration.composites.get(source.vertexOccurrence)?.children ?? []).filter((id) => {
    const child = configuration.journeys.get(id)!;
    return child.status === "exited" && child.vertex === exit;
  });

function localCandidates(configuration: Configuration, source: JourneyOccurrence, { edge, to, direction, collection }: Crossing): readonly GraphCandidate[] {
  const offered = { ...offering(source, edge), target: to };
  if (collection !== undefined) return [{ ...offered, rule: "state-collection", limit: `StateCollection ${collection} execution is not implemented` }];
  if (edge.fromExit !== undefined) return exitedChildren(configuration, source, edge.fromExit).map((child) => ({ ...offered, rule: "exit-continuation", child, required: true }));
  return [direction === undefined ? { ...offered, rule: "transition" } : { ...offered, rule: "adjacent", direction }];
}

function compositionCandidate(model: GraphModel, configuration: Configuration, source: JourneyOccurrence, edge: ModelEntryTransition): GraphCandidate {
  const { journey, state } = model.entries.get(edge.toEntry!)!;
  const offered = { ...offering(source, edge), rule: "composition", target: state } as const;
  const sibling = siblingOf(configuration, source, journey);
  if (!sibling) return { ...offered, limit: `${journey} is not a direct sibling of ${source.journey} in its CompositeState` };
  const selecting = { ...offered, targetJourney: sibling.id };
  return sibling.status === "active" ? selecting : { ...selecting, limit: `the target sibling ${journey} is not active` };
}

const navigations = { invoking: { rule: "invocation", type: "InvokingTransition" }, outgoing: { rule: "entry-transition", type: "OutgoingTransition" } } as const;

function entryCandidate(model: GraphModel, configuration: Configuration, source: JourneyOccurrence, edge: ModelEntryTransition): GraphCandidate {
  if (edge.kind === "composition") return compositionCandidate(model, configuration, source, edge);
  const { rule, type } = navigations[edge.kind];
  const offered = { ...offering(source, edge), rule };
  if (edge.toEntry === undefined) return { ...offered, limit: `${edge.id} at ${source.id}: ${type} with EntrySelector is not supported` };
  return { ...offered, target: model.entries.get(edge.toEntry)!.state };
}

/** Everything the current vertex of an active occurrence offers. */
export const candidatesAt = (model: GraphModel, configuration: Configuration, source: JourneyOccurrence): readonly GraphCandidate[] => [
  ...crossingsFrom(model, source.journey, source.vertex).flatMap((crossing) => localCandidates(configuration, source, crossing)),
  ...entryTransitionsFrom(model, source.vertex).map((edge) => entryCandidate(model, configuration, source, edge))
];

/** Candidates in a stable order: by source occurrence, then edge, then direction. */
export function compareCandidates(left: GraphCandidate, right: GraphCandidate): number {
  return allocationOrder(left.source) - allocationOrder(right.source)
    || (left.edge < right.edge ? -1 : left.edge > right.edge ? 1 : 0)
    || (left.direction ?? "").localeCompare(right.direction ?? "");
}

export const candidateKey = (candidate: GraphCandidate) => [candidate.rule, candidate.source, candidate.sourceVertex, candidate.edge, candidate.direction ?? "", candidate.child ?? ""].join("\u0000");
