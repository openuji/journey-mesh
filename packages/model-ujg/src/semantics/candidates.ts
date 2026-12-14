import type { Instruction } from "../instruction.js";
import type { ModelEntryTransition, ModelTransition } from "../graph/model.js";
import type { UjgModel } from "../model/model.js";
import type { Id } from "../modules/core.js";
import { activeJourneys, allocationOrder, journeyOccurrence, type Configuration, type JourneyOccurrence, type OccurrenceId } from "./configuration.js";
import type { Footprint } from "./footprint.js";
import type { Movement } from "./movement.js";

export type CandidateRule = "transition" | "exit-continuation" | "composition" | "invocation" | "entry-transition" | "adjacent" | "state-collection";

/**
 * A movement the Graph offers in the current configuration. A candidate is structural: it says nothing about whether
 * the movement is eligible at run time, and `supported` says only whether this binding can perform it.
 */
export type Candidate = Readonly<{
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
  direction?: "forward" | "backward";
  command?: Id;
  guard?: Id;
  conditionSets: readonly Id[];
  /** A required movement must happen before any other work: an exit continuation. */
  required: boolean;
  supported: boolean;
  reason?: string;
}>;

/** What a movement executes as, with the occurrence and entry context it runs in. */
export type MoveInstruction = Readonly<{ instruction: Instruction; occurrence: OccurrenceId; entry: Id }>;

/**
 * What a rule holds in the current configuration until `scope` completes or is cancelled: vertex stays in `suspended`
 * neither originate movements nor may be mutated, and the CompositeStates in `retained` take no parent movement.
 * Everything else, inside or outside `scope`, stays as available as without it.
 */
export type ScopeConstraint = Readonly<{
  scope: OccurrenceId;
  suspended: readonly OccurrenceId[];
  /** CompositeState occurrences retained around a suspended stay. */
  retained: readonly OccurrenceId[];
  description: string;
}>;

/** A candidate this binding discovers structurally but cannot execute. */
export type UnsupportedCandidate = Candidate & Readonly<{ supported: false; reason: string }>;

type RuleBase = Readonly<{
  readonly rule: CandidateRule;
  /** The suspensions and retentions this rule imposes on `configuration`, if any. */
  constraints?(configuration: Configuration): readonly ScopeConstraint[];
}>;

/** A movement rule this binding executes and projects into a lowering instruction. */
export type ExecutableMoveRule = RuleBase & Readonly<{
  readonly executable: true;
  candidates(model: UjgModel, configuration: Configuration): Candidate[];
  /** The direct movement a candidate performs, or none when it names no occurrence to move. */
  movement(model: UjgModel, configuration: Configuration, candidate: Candidate): Movement | undefined;
  instruction(model: UjgModel, configuration: Configuration, candidate: Candidate): MoveInstruction;
}>;

/** A discovery-only rule: surfaces structural candidates so policies never mistake unsupported work for completion. */
export type DiscoveryMoveRule = RuleBase & Readonly<{
  readonly executable: false;
  candidates(model: UjgModel, configuration: Configuration): UnsupportedCandidate[];
  /** The occurrences the movement would read and write, as a conservative scheduling dependency. */
  footprint(model: UjgModel, configuration: Configuration, candidate: Candidate): Footprint;
}>;

export type MoveRule = ExecutableMoveRule | DiscoveryMoveRule;

/** The direct sibling Journey occurrence that owns `entry`, in the source's own CompositeState occurrence. */
export function siblingFor(model: UjgModel, configuration: Configuration, source: JourneyOccurrence, entry: Id): JourneyOccurrence | undefined {
  const owner = model.graph.entries.get(entry)!.journey;
  const scope = source.parentScope === undefined ? undefined : configuration.composites.get(source.parentScope);
  return scope?.children.map((id) => journeyOccurrence(configuration, id)).find((child) => child.journey === owner && child.id !== source.id);
}

/** Shared instruction projection for entry transitions (CompositionTransition, InvokingTransition, and OutgoingTransition). */
export function entryTransitionInstruction(_model: UjgModel, configuration: Configuration, candidate: Candidate): MoveInstruction {
  const source = journeyOccurrence(configuration, candidate.source);
  return {
    instruction: { kind: "entry-transition", transition: candidate.edge, source: source.vertex, toEntry: candidate.toEntry! },
    occurrence: source.id,
    entry: source.entry
  };
}

/** The ConditionalTransitionSets an edge belongs to, in deterministic code-unit order. */
export const conditionSetsOf = (model: UjgModel, edge: Id): readonly Id[] =>
  Object.freeze(
    [...model.condition.conditionSets.values()]
      .filter((set) => set.transitions.includes(edge))
      .map((set) => set.id)
      .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
  );

/** The candidate fields the offering Journey occurrence determines: itself and its current vertex stay. */
export const sourceFields = (occurrence: JourneyOccurrence): Pick<Candidate, "source" | "sourceVertex"> => ({
  source: occurrence.id,
  sourceVertex: occurrence.vertexOccurrence
});

/** The candidate fields a Graph edge determines by itself: its identity, target entry, Command, guard and sets. */
export const edgeFields = (model: UjgModel, edge: ModelTransition | ModelEntryTransition): Pick<Candidate, "edge" | "toEntry" | "command" | "guard" | "conditionSets"> => ({
  edge: edge.id,
  ...(edge.toEntry ? { toEntry: edge.toEntry } : {}),
  ...(edge.command ? { command: edge.command } : {}),
  ...(model.condition.guards.has(edge.id) ? { guard: model.condition.guards.get(edge.id)! } : {}),
  conditionSets: conditionSetsOf(model, edge.id)
});

/** The EntryTransitions of one kind that the current State of `occurrence` offers. */
export function entryTransitionsAt(model: UjgModel, occurrence: JourneyOccurrence, kind: ModelEntryTransition["kind"]): readonly ModelEntryTransition[] {
  const vertex = model.graph.vertices.get(occurrence.vertex);
  if (vertex?.kind !== "state") return [];
  return vertex.toEntryTransitions.map((id) => model.graph.entryTransitions.get(id)!).filter((item) => item.kind === kind);
}

/**
 * Candidates for the entry transitions of one kind at every current State, each targeting the State of its fixed entry
 * when it has one. `unsupportedReason` says why this binding cannot perform one, if it cannot.
 */
export function entryCandidates(
  model: UjgModel,
  configuration: Configuration,
  kind: ModelEntryTransition["kind"],
  rule: CandidateRule,
  unsupportedReason: (source: JourneyOccurrence, edge: ModelEntryTransition) => string | undefined
): Candidate[] {
  return activeJourneys(configuration).flatMap((source) => entryTransitionsAt(model, source, kind).map((edge): Candidate => {
    const entry = edge.toEntry === undefined ? undefined : model.graph.entries.get(edge.toEntry);
    const draft = { rule, ...sourceFields(source), ...(entry ? { target: entry.state } : {}), ...edgeFields(model, edge), required: false };
    const reason = unsupportedReason(source, edge);
    return reason === undefined ? { ...draft, supported: true } : { ...draft, supported: false, reason };
  }));
}

/** The Transitions of `journey` that continue from its CompositeState `composite` once a child reaches `exit`. */
export const exitContinuations = (model: UjgModel, journey: Id, composite: Id, exit: Id): readonly ModelTransition[] =>
  model.graph.journeys.get(journey)!.transitions.map((id) => model.graph.transitions.get(id)!)
    .filter((edge) => edge.kind === "transition" && edge.from === composite && edge.fromExit === exit);

/** Candidates in a stable order: by source occurrence, then edge, then direction. */
export function compareCandidates(left: Candidate, right: Candidate): number {
  return allocationOrder(left.source) - allocationOrder(right.source)
    || (left.edge < right.edge ? -1 : left.edge > right.edge ? 1 : 0)
    || (left.direction ?? "").localeCompare(right.direction ?? "");
}

export const candidateKey = (candidate: Candidate) => [candidate.rule, candidate.source, candidate.sourceVertex, candidate.edge, candidate.direction ?? "", candidate.child ?? ""].join("\u0000");
