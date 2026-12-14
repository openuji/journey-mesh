// The direct movement a candidate performs, and its Graph authorization. A movement says which primitive moves which
// occurrence towards which vertex or entry, never a lifecycle consequence. Authorization checks that statement against
// the declared edge and the current configuration, whoever made it.
import type { Id } from "../modules/core.js";
import type { GraphCandidate } from "./candidates.js";
import { siblingOf, type Configuration, type JourneyOccurrence, type OccurrenceId } from "./configuration.js";
import { crossingsFrom, entryTransitionsFrom } from "./edges.js";
import { permitsEntry, type GraphModel, type ModelEntryTransition, type ModelTransition } from "./model.js";
import { expectedDestinations, memberKey, sameMember, selectedEntries, type ConcreteMember } from "./concrete.js";
import type { EntrySelection } from "./scope.js";

/** `entry` is absent only when an EntrySelector leaves the destination open; such a movement cannot be performed. */
type Arriving = Readonly<{ member?: ConcreteMember; arrivals?: readonly ConcreteMember[] }>;
export type Movement = (
  /** Leave the occurrence's current stay and enter another vertex of its Journey. */
  | Readonly<{ kind: "enter"; occurrence: OccurrenceId; vertex: Id; selection?: EntrySelection }>
  /** Reach one of the occurrence's own JourneyExits. */
  | Readonly<{ kind: "exit"; occurrence: OccurrenceId; exit: Id }>
  /** Select the vertex of a sibling occurrence through one of its entries. */
  | Readonly<{ kind: "select"; occurrence: OccurrenceId; vertex: Id; entry: Id }>
  /** Retain and suspend the occurrence's current stay and enter the invoked Journey. */
  | Readonly<{ kind: "suspend"; occurrence: OccurrenceId; edge: Id; entry?: Id }>
  /** Leave the occurrence's scope and enter a fresh root Journey occurrence, with no return. */
  | Readonly<{ kind: "depart"; occurrence: OccurrenceId; entry?: Id }>
) & Arriving;

/** A candidate in its configuration. */
export type Situation = Readonly<{ model: GraphModel; before: Configuration; candidate: GraphCandidate }>;

/** The child entries `toEntry` selects: its owning child Journey's, if any. */
export const selectionOf = (model: GraphModel, toEntry: Id | undefined): EntrySelection =>
  new Map(toEntry === undefined ? [] : [[model.entries.get(toEntry)!.journey, toEntry]]);

/** The movement a candidate states, or none when it names no occurrence to move. */
export function movementOf(model: GraphModel, { rule, edge, source, target, toEntry, targetJourney, targetMember, arrivals }: GraphCandidate): Movement | undefined {
  const concrete = { ...(targetMember ? { member: targetMember } : {}), ...(arrivals ? { arrivals } : {}) };
  const entry = { ...concrete, ...(toEntry === undefined ? {} : { entry: toEntry }) };
  if (rule === "composition") return targetJourney === undefined ? undefined : { kind: "select", occurrence: targetJourney, vertex: target!, entry: toEntry!, ...concrete };
  if (rule === "invocation") return { kind: "suspend", occurrence: source, edge, ...entry };
  if (rule === "entry-transition") return { kind: "depart", occurrence: source, ...entry };
  if (model.vertices.get(target!)!.kind === "exit") return { kind: "exit", occurrence: source, exit: target! };
  return { kind: "enter", occurrence: source, vertex: target!, selection: selectionOf(model, toEntry), ...concrete };
}

const sameSelection = (stated: EntrySelection = new Map(), declared: EntrySelection) =>
  stated.size === declared.size && [...declared].every(([journey, entry]) => stated.get(journey) === entry);

/** A `fromExit` edge continues from the child that reached that exit; any other edge names no child. */
function continues({ before, candidate }: Situation, source: JourneyOccurrence, edge: ModelTransition): boolean {
  if (edge.fromExit === undefined) return candidate.child === undefined;
  const child = before.journeys.get(candidate.child ?? "");
  return child?.parentScope === source.vertexOccurrence && child.status === "exited" && child.vertex === edge.fromExit;
}

/** The declared edge the candidate takes out of the source's current vertex to its target, in its stated direction. */
function localEdge(situation: Situation, source: JourneyOccurrence): ModelTransition | undefined {
  const { model, candidate } = situation;
  const taken = crossingsFrom(model, source.journey, source.vertex)
    .find(({ edge, to, direction }) => edge.id === candidate.edge && to === candidate.target && direction === candidate.direction);
  if (!taken || !continues(situation, source, taken.edge)) return undefined;
  return memberEndpoint(situation, source, taken) ? taken.edge : undefined;
}

function memberEndpoint(situation: Situation, source: JourneyOccurrence, taken: ReturnType<typeof crossingsFrom>[number]): boolean {
  const { candidate } = situation;
  const expected = expectedDestinations(situation.before, source, taken.edge.id, taken.direction);
  if (taken.collection && !expected?.some((member) => sameMember(member, candidate.targetMember))) return candidate.limit !== undefined;
  if (taken.collection === undefined && source.vertex === candidate.target && !sameMember(source.member, candidate.targetMember)) return false;
  if (candidate.targetMember && source.vertex !== candidate.target && !expected?.some((member) => sameMember(member, candidate.targetMember))) return false;
  return true;
}

function selects(situation: Situation, source: JourneyOccurrence, edge: ModelEntryTransition, entry: Id | undefined): boolean {
  if (entry !== situation.candidate.toEntry) return false;
  if (entry !== undefined && situation.candidate.target !== situation.model.entries.get(entry)?.state) return false;
  if (edge.toEntry !== undefined) return edge.toEntry === entry;
  if (entry === undefined) return situation.candidate.limit !== undefined;
  if (!permitsEntry(situation.model, edge, entry)) return false;
  const supplied = selectedEntries(situation.before, source, edge.entrySelector!);
  return supplied === undefined || supplied.includes(entry);
}

/** The entry transition of `kind` that the source's current State offers as the candidate's edge. */
const offeredAt = ({ model, candidate }: Situation, source: JourneyOccurrence, kind: ModelEntryTransition["kind"]) =>
  entryTransitionsFrom(model, source.vertex).find((edge) => edge.id === candidate.edge && edge.kind === kind);

type Ground<K extends Movement["kind"]> = (situation: Situation, source: JourneyOccurrence, movement: Extract<Movement, { kind: K }>) => boolean;

/** The declared Graph relationship that grounds each primitive. */
const grounds: { [K in Movement["kind"]]: Ground<K> } = {
  enter(situation, source, { occurrence, vertex, selection, member }) {
    const edge = localEdge(situation, source);
    return edge !== undefined && occurrence === source.id && vertex === situation.candidate.target
      && sameMember(member, situation.candidate.targetMember)
      && situation.model.vertices.get(vertex)?.kind !== "exit" && sameSelection(selection, selectionOf(situation.model, edge.toEntry));
  },
  exit: (situation, source, { occurrence, exit }) => localEdge(situation, source)?.kind === "transition" && occurrence === source.id
    && exit === situation.candidate.target && situation.model.journeys.get(source.journey)!.exits.includes(exit),
  select(situation, source, { occurrence, vertex, entry }) {
    const { model, before, candidate } = situation;
    if (offeredAt(situation, source, "composition")?.toEntry !== entry) return false;
    const { journey, state } = model.entries.get(entry)!;
    const sibling = siblingOf(before, source, journey);
    return sibling?.id === occurrence && vertex === state && (candidate.limit !== undefined || sibling.status === "active");
  },
  suspend(situation, source, { occurrence, edge, entry }) {
    const declared = offeredAt(situation, source, "invoking");
    return declared !== undefined && occurrence === source.id && edge === declared.id && selects(situation, source, declared, entry);
  },
  depart(situation, source, { occurrence, entry }) {
    const declared = offeredAt(situation, source, "outgoing");
    return declared !== undefined && occurrence === source.id && selects(situation, source, declared, entry);
  }
};

const grounded = <K extends Movement["kind"]>(situation: Situation, source: JourneyOccurrence, movement: Extract<Movement, { kind: K }>) =>
  (grounds[movement.kind] as Ground<K>)(situation, source, movement);

/** Why the Graph does not authorize `movement` for the candidate, if it does not: a defect of whatever stated it. */
export function unauthorized(situation: Situation, movement: Movement): string | undefined {
  const { before, candidate } = situation;
  const source = before.journeys.get(candidate.source);
  const offering = source?.status === "active" && source.vertexOccurrence === candidate.sourceVertex && sameMember(source.member, candidate.sourceMember);
  const arrivals = JSON.stringify(movement.arrivals?.map(memberKey) ?? []) === JSON.stringify(candidate.arrivals?.map(memberKey) ?? []);
  if (offering && arrivals && grounded(situation, source, movement)) return undefined;
  return `${candidate.edge} at ${candidate.source}: the Graph does not ground ${movement.kind} of ${movement.occurrence}`;
}
