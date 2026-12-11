// The direct movement a rule's candidate performs, and its Graph authorization. A rule states which primitive moves
// which occurrence towards which vertex or entry, never a lifecycle consequence. Authorization checks that intent
// against the declared edge and the current configuration, apart from what this binding supports.
import { localEdgesAt, type LocalEdge } from "../model/local-edges.js";
import type { Id, ModelEntryTransition, UjgModel } from "../model/model.js";
import { bindingOf } from "./concrete.js";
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
  new Map(toEntry === undefined ? [] : [[model.entries.get(toEntry)!.journey, toEntry]]);

const sameSelection = (stated: EntrySelection = new Map(), declared: EntrySelection) =>
  stated.size === declared.size && [...declared].every(([journey, entry]) => stated.get(journey) === entry);

/** Which rule offers a declaration. Collection ownership also distinguishes a member move from ordinary self-re-entry. */
export function localRule(edge: LocalEdge, configuration: Configuration): "state-collection" | "transition" | "adjacent" | "exit-continuation" {
  if (edge.collection !== undefined && !bindingOf(configuration)) return "state-collection";
  return edge.declaration.fromExit === undefined ? edge.declaration.kind : "exit-continuation";
}

/** Re-read the declaration and separately verify the live child whose exit the candidate claims. */
export function declaredLocalEdge({ model, before, candidate }: Situation, source: JourneyOccurrence): LocalEdge | undefined {
  if (candidate.required !== (candidate.child !== undefined)) return;
  const child = candidate.child === undefined ? undefined : before.journeys.get(candidate.child);
  if (candidate.child !== undefined && (child?.status !== "exited" || child.parentScope !== source.vertexOccurrence)) return;
  return localEdgesAt(model, source, child?.vertex).find(edge => edge.declaration.id === candidate.edge && localRule(edge, before) === candidate.rule
    && (candidate.rule === "state-collection" || edge.collection === candidate.collection)
    && edge.direction === candidate.direction && edge.to === candidate.target && edge.declaration.toEntry === candidate.toEntry);
}

/** The entry transition of `kind` that the source's current State offers as the candidate's edge. */
const offeredAt = ({ model, candidate }: Situation, source: JourneyOccurrence, kind: ModelEntryTransition["kind"]) =>
  entryTransitionsAt(model, source, kind).find((edge) => edge.id === candidate.edge);

type Ground<K extends Movement["kind"]> = (situation: Situation, source: JourneyOccurrence, movement: Extract<Movement, { kind: K }>) => boolean;

/** The declared Graph relationship that grounds each primitive. */
const grounds: { [K in Movement["kind"]]: Ground<K> } = {
  enter(situation, source, { occurrence, vertex, selection }) {
    const edge = declaredLocalEdge(situation, source);
    return edge !== undefined && occurrence === source.id && vertex === situation.candidate.target
      && situation.model.vertices.get(vertex)?.kind !== "exit" && sameSelection(selection, selectionOf(situation.model, edge.declaration.toEntry));
  },
  exit: (situation, source, { occurrence, exit }) => declaredLocalEdge(situation, source)?.declaration.kind === "transition" && occurrence === source.id
    && exit === situation.candidate.target && situation.model.journeys.get(source.journey)!.exits.includes(exit),
  select(situation, source, { occurrence, vertex, entry }) {
    const { model, before, candidate } = situation;
    if (offeredAt(situation, source, "composition")?.toEntry !== entry) return false;
    const sibling = siblingFor(model, before, source, entry);
    return sibling?.id === occurrence && candidate.targetJourney === occurrence && vertex === model.entries.get(entry)!.state && (!candidate.supported || sibling.status === "active");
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
  if (offering && grounded(situation, source, movement)) {
    const binding = bindingOf(before);
    if (binding ? binding.permits(before, candidate, movement) : !candidate.concrete) return undefined;
  }
  return `${candidate.edge} at ${candidate.source}: the Graph does not ground ${movement.kind} of ${movement.occurrence}`;
}
