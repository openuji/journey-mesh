// The direct movement a rule's candidate performs, and its Graph authorization. A rule states which primitive moves
// which occurrence towards which vertex or entry, never a lifecycle consequence. Authorization checks that intent
// against the declared edge and the current configuration, apart from what this binding supports.
import type { ModelEntryTransition, ModelTransition } from "../graph/model.js";
import type { UjgModel } from "../model/model.js";
import type { Id } from "../modules/core.js";
import { entryTransitionsAt, siblingFor, type Candidate } from "./candidates.js";
import type { Configuration, JourneyOccurrence, OccurrenceId } from "./configuration.js";
import type { EntrySelection } from "./scope.js";

/** `entry` is absent only when an EntrySelector leaves the destination open; such a movement cannot be performed. */
export type Movement =
  /** Leave the occurrence's current stay and enter another vertex of its Journey. */
  | Readonly<{ kind: "enter"; occurrence: OccurrenceId; vertex: Id; selection?: EntrySelection }>
  /** Reach one of the occurrence's own JourneyExits. */
  | Readonly<{ kind: "exit"; occurrence: OccurrenceId; exit: Id }>
  /** Select the vertex of a sibling occurrence through one of its entries. */
  | Readonly<{ kind: "select"; occurrence: OccurrenceId; vertex: Id; entry: Id }>
  /** Retain and suspend the occurrence's current stay and enter the invoked Journey. */
  | Readonly<{ kind: "suspend"; occurrence: OccurrenceId; edge: Id; entry?: Id }>
  /** Leave the occurrence's scope and enter a fresh root Journey occurrence, with no return. */
  | Readonly<{ kind: "depart"; occurrence: OccurrenceId; entry?: Id }>;

/** A candidate in its configuration. */
export type Situation = Readonly<{ model: UjgModel; before: Configuration; candidate: Candidate }>;

/** The child entries `toEntry` selects: its owning child Journey's, if any. */
export const selectionOf = (model: UjgModel, toEntry: Id | undefined): EntrySelection =>
  new Map(toEntry === undefined ? [] : [[model.graph.entries.get(toEntry)!.journey, toEntry]]);

const sameSelection = (stated: EntrySelection = new Map(), declared: EntrySelection) =>
  stated.size === declared.size && [...declared].every(([journey, entry]) => stated.get(journey) === entry);

/** The ends of a local edge as the candidate takes it: adjacency in its stated direction, a Transition only forward. */
function endsOf(edge: ModelTransition, direction: Candidate["direction"]): readonly [Id, Id] | undefined {
  if (edge.kind === "transition") return direction === undefined ? [edge.from, edge.to] : undefined;
  if (direction === "forward") return [edge.from, edge.to];
  return direction === "backward" ? [edge.to, edge.from] : undefined;
}

/** A `fromExit` edge continues from the child that reached that exit; any other edge names no child. */
function continues({ before, candidate }: Situation, source: JourneyOccurrence, edge: ModelTransition): boolean {
  if (edge.fromExit === undefined) return candidate.child === undefined;
  const child = before.journeys.get(candidate.child ?? "");
  return child?.parentScope === source.vertexOccurrence && child.status === "exited" && child.vertex === edge.fromExit;
}

/** The declared local edge of the source's Journey that leads from its current vertex to the candidate's target. */
function localEdge(situation: Situation, source: JourneyOccurrence): ModelTransition | undefined {
  const { model, candidate } = situation;
  const declared = model.graph.journeys.get(source.journey)!.transitions.includes(candidate.edge) ? model.graph.transitions.get(candidate.edge) : undefined;
  const ends = declared && endsOf(declared, candidate.direction);
  return ends?.[0] === source.vertex && ends[1] === candidate.target && continues(situation, source, declared!) ? declared : undefined;
}

/** The entry transition of `kind` that the source's current State offers as the candidate's edge. */
const offeredAt = ({ model, candidate }: Situation, source: JourneyOccurrence, kind: ModelEntryTransition["kind"]) =>
  entryTransitionsAt(model, source, kind).find((edge) => edge.id === candidate.edge);

type Ground<K extends Movement["kind"]> = (situation: Situation, source: JourneyOccurrence, movement: Extract<Movement, { kind: K }>) => boolean;

/** The declared Graph relationship that grounds each primitive. */
const grounds: { [K in Movement["kind"]]: Ground<K> } = {
  enter(situation, source, { occurrence, vertex, selection }) {
    const edge = localEdge(situation, source);
    return edge !== undefined && occurrence === source.id && vertex === situation.candidate.target
      && situation.model.graph.vertices.get(vertex)?.kind !== "exit" && sameSelection(selection, selectionOf(situation.model, edge.toEntry));
  },
  exit: (situation, source, { occurrence, exit }) => localEdge(situation, source)?.kind === "transition" && occurrence === source.id
    && exit === situation.candidate.target && situation.model.graph.journeys.get(source.journey)!.exits.includes(exit),
  select(situation, source, { occurrence, vertex, entry }) {
    const { model, before, candidate } = situation;
    if (offeredAt(situation, source, "composition")?.toEntry !== entry) return false;
    const sibling = siblingFor(model, before, source, entry);
    return sibling?.id === occurrence && vertex === model.graph.entries.get(entry)!.state && (!candidate.supported || sibling.status === "active");
  },
  suspend(situation, source, { occurrence, edge, entry }) {
    const declared = offeredAt(situation, source, "invoking");
    return declared !== undefined && occurrence === source.id && edge === declared.id && entry === declared.toEntry;
  },
  depart(situation, source, { occurrence, entry }) {
    const declared = offeredAt(situation, source, "outgoing");
    return declared !== undefined && occurrence === source.id && entry === declared.toEntry;
  }
};

const grounded = <K extends Movement["kind"]>(situation: Situation, source: JourneyOccurrence, movement: Extract<Movement, { kind: K }>) =>
  (grounds[movement.kind] as Ground<K>)(situation, source, movement);

/** Why the Graph does not authorize `movement` for the candidate, if it does not: a defect of the rule that stated it. */
export function unauthorized(situation: Situation, movement: Movement): string | undefined {
  const { before, candidate } = situation;
  const source = before.journeys.get(candidate.source);
  const offering = source?.status === "active" && source.vertexOccurrence === candidate.sourceVertex;
  if (offering && grounded(situation, source, movement)) return undefined;
  return `${candidate.edge} at ${candidate.source}: the Graph does not ground ${movement.kind} of ${movement.occurrence}`;
}
