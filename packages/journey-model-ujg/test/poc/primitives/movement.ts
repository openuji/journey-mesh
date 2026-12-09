// Direct Graph movement intent. A construct producer says which semantic primitive its candidate performs, on which
// occurrence and towards which vertex or entry; it never states a lifecycle consequence such as a departed scope, a
// cancellation, a return or a footprint. Those follow from the primitive in lifecycle.ts.
import type { Id, UjgModel } from "../../../src/model/model.js";
import type { Candidate, CandidateRule } from "../../../src/semantics/candidates.js";
import type { Configuration, OccurrenceId } from "../../../src/semantics/configuration.js";
import type { EntrySelection } from "../../../src/semantics/scope.js";

export type Movement =
  /** Leave the occurrence's current stay and enter another vertex of its Journey (spec 219, 235, 109). */
  | Readonly<{ kind: "enter"; occurrence: OccurrenceId; vertex: Id; selection?: EntrySelection }>
  /** Reach one of the occurrence's own JourneyExits (spec 349). */
  | Readonly<{ kind: "exit"; occurrence: OccurrenceId; exit: Id }>
  /** Select a sibling's vertex through one of its entries (spec 397–405). */
  | Readonly<{ kind: "select"; occurrence: OccurrenceId; vertex: Id; entry: Id }>
  /** Suspend the occurrence's current stay and enter the invoked Journey (spec 329, 339). */
  | Readonly<{ kind: "suspend"; occurrence: OccurrenceId; edge: Id; entry?: Id }>
  /** Leave the occurrence and enter a fresh root Journey occurrence, with no return (spec 311). */
  | Readonly<{ kind: "depart"; occurrence: OccurrenceId; entry?: Id }>;

export type World = Readonly<{ model: UjgModel; before: Configuration; candidate: Candidate }>;
/** A construct's direct intent for its candidate, or none when the candidate names no occurrence to move. */
export type Producer = (world: World) => Movement | undefined;

/** Transitions, AdjacentTransitions, exit continuations and StateCollection members move within the offering Journey. */
const local: Producer = ({ model, candidate }) => {
  const target = candidate.target!;
  if (model.vertices.get(target)?.kind === "exit") return { kind: "exit", occurrence: candidate.source, exit: target };
  const owner = candidate.toEntry === undefined ? undefined : model.entries.get(candidate.toEntry)?.journey;
  return { kind: "enter", occurrence: candidate.source, vertex: target, ...(owner ? { selection: new Map([[owner, candidate.toEntry!]]) } : {}) };
};

export const producers = {
  transition: local,
  "exit-continuation": local,
  adjacent: local,
  "state-collection": local,
  composition: ({ candidate }) => candidate.targetJourney === undefined ? undefined
    : { kind: "select", occurrence: candidate.targetJourney, vertex: candidate.target!, entry: candidate.toEntry! },
  invocation: ({ candidate }) => ({ kind: "suspend", occurrence: candidate.source, edge: candidate.edge, ...(candidate.toEntry ? { entry: candidate.toEntry } : {}) }),
  "entry-transition": ({ candidate }) => ({ kind: "depart", occurrence: candidate.source, ...(candidate.toEntry ? { entry: candidate.toEntry } : {}) })
} satisfies Record<CandidateRule, Producer>;

export type Producers = Readonly<Record<CandidateRule, Producer>>;
