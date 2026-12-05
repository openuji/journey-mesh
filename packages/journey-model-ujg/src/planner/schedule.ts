// Deterministic scheduling of locally resolved work inside one Step subject. A schedule is one test realization: it
// does not claim that the order is necessary, intended by the Graph, or safe for every domain, and it never takes an
// order from `subjourneys` or serialized nodes. Candidates and local decisions are recomputed after every movement.
import { unsupported } from "../document.js";
import type { Id, UjgModel } from "../model/model.js";
import { candidateKey, type Candidate } from "../semantics/candidates.js";
import { ancestry, journeyOccurrence, journeyPath as pathKey, type Configuration, type OccurrenceId } from "../semantics/configuration.js";
import { conflicts, footprint } from "../semantics/footprint.js";
import { apply, candidates } from "../semantics/kernel.js";
import { localDecisions, type LocalPolicy } from "./policy.js";

/** Identity of the default policy: round-robin over occurrences by Journey path, among non-conflicting movements. */
export const schedulePolicyId = "round-robin/v1";
export const defaultMaxMoves = 256;

/** An explicit test-policy choice: a Graph edge, and its source Journey where the edge is offered at several. */
export type ExecutionChoice = Readonly<{ edge: Id; journey?: Id }>;

export type SchedulePolicy = LocalPolicy & Readonly<{
  /** Choices applied in this order, each once, as soon as its edge is offered. A choice left unused fails. */
  choices?: readonly ExecutionChoice[];
  maxMoves?: number;
}>;

export type ScheduledMove = Readonly<{ candidate: Candidate; reason: "required" | "choice" | "round-robin"; before: Configuration; after: Configuration }>;

/** Why the walk of a subject stopped: it was left, or no progression remains. Neither is joint Graph completion. */
export type Endpoint = "exit" | "quiescent";

export type Schedule = Readonly<{
  policy: typeof schedulePolicyId;
  moves: readonly ScheduledMove[];
  configuration: Configuration;
  endpoint: Endpoint;
  /** Discovered candidates the policy left aside; never counted as covered. */
  notSelected: readonly Candidate[];
}>;

type Next = Readonly<{ candidate: Candidate; reason: ScheduledMove["reason"] }>;
type State = { configuration: Configuration; moves: ScheduledMove[]; choice: number; last: string; seen: Set<string>; notSelected: Map<string, Candidate> };

/** Moves the subject's active descendants until the subject is left or nothing more is owed. */
export function schedule(model: UjgModel, start: Configuration, subject: OccurrenceId, policy: SchedulePolicy = {}): Schedule {
  assertChoiceEdges(model, policy.choices ?? []);
  const state: State = { configuration: start, moves: [], choice: 0, last: "", seen: new Set([signature(start, 0, "")]), notSelected: new Map() };
  const limit = policy.maxMoves ?? defaultMaxMoves;
  for (;;) {
    const required = requiredMove(state, model, policy);
    if (!required && !isCurrent(state.configuration, subject)) return finish(state, "exit", policy);
    const next = required ?? optionalMove(state, model, subject, policy);
    if (!next) return finish(state, "quiescent", policy);
    if (state.moves.length >= limit) unsupported(`Walk of ${subjectName(start, subject)} exceeds ${limit} moves`);
    advance(state, model, next);
  }
}

function assertChoiceEdges(model: UjgModel, choices: readonly ExecutionChoice[]): void {
  for (const choice of choices) if (!model.transitions.has(choice.edge) && !model.entryTransitions.has(choice.edge)) unsupported(`Execution choice ${choice.edge} is not a Graph edge`);
}

const optionalMove = (state: State, model: UjgModel, subject: OccurrenceId, policy: SchedulePolicy) =>
  choiceMove(state, model, subject, policy) ?? roundRobinMove(state, model, subject, policy);

function finish(state: State, endpoint: Endpoint, policy: SchedulePolicy): Schedule {
  const unused = (policy.choices ?? []).slice(state.choice);
  if (unused.length) unsupported(`Execution choice ${unused[0].edge} was not used: it is stale or never offered in this walk`);
  return Object.freeze({ policy: schedulePolicyId, moves: Object.freeze(state.moves), configuration: state.configuration, endpoint, notSelected: Object.freeze([...state.notSelected.values()]) });
}

function advance(state: State, model: UjgModel, next: Next): void {
  const before = state.configuration;
  const after = apply(model, before, next.candidate);
  if (next.reason === "choice") state.choice += 1;
  if (next.reason === "round-robin") state.last = pathKey(before, next.candidate.source);
  const key = signature(after, state.choice, state.last);
  if (state.seen.has(key)) unsupported(`No progress: ${describe(before, next.candidate)} repeats an earlier configuration`);
  state.seen.add(key);
  state.moves.push(Object.freeze({ candidate: next.candidate, reason: next.reason, before, after }));
  state.configuration = after;
}

/** An already-triggered exit continuation is taken before any other work. */
function requiredMove(state: State, model: UjgModel, policy: SchedulePolicy): Next | undefined {
  const required = candidates(model, state.configuration).filter((candidate) => candidate.required);
  if (!required.length) return undefined;
  const atSource = required.filter((candidate) => candidate.source === required[0].source);
  const chosen = atSource.length > 1 ? atSource.filter((candidate) => matches(state, candidate, policy)) : atSource;
  if (chosen.length !== 1) unsupported(`Unresolved exit continuation at ${journeyOccurrence(state.configuration, required[0].source).journey}: ${atSource.map((item) => item.edge).join(", ")}`);
  if (!chosen[0].supported) unsupported(`Required ${describe(state.configuration, chosen[0])} is not supported: ${chosen[0].reason}`);
  return { candidate: chosen[0], reason: atSource.length > 1 ? "choice" : "required" };
}

/** The next explicit choice, once its edge is offered in the subject. */
function choiceMove(state: State, model: UjgModel, subject: OccurrenceId, policy: SchedulePolicy): Next | undefined {
  const offered = inScope(state.configuration, candidates(model, state.configuration), subject).filter((candidate) => matches(state, candidate, policy));
  if (!offered.length) return undefined;
  if (offered.length > 1) unsupported(`Execution choice ${offered[0].edge} is offered at ${offered.length} occurrences; name its source Journey`);
  if (!offered[0].supported) unsupported(`Execution choice selects ${describe(state.configuration, offered[0])}, which is not supported: ${offered[0].reason}`);
  return { candidate: offered[0], reason: "choice" };
}

/** One selected movement per occurrence; the next after the last occurrence moved, by Journey path. */
function roundRobinMove(state: State, model: UjgModel, subject: OccurrenceId, policy: SchedulePolicy): Next | undefined {
  const configuration = state.configuration;
  const selected: Candidate[] = [];
  for (const [source, decision] of localDecisions(inScope(configuration, candidates(model, configuration), subject), policy)) {
    if (decision.kind === "ambiguous") unsupported(`Unresolved branch at ${journeyOccurrence(configuration, source).journey} (${source}): ${decision.candidates.map((item) => item.edge).join(", ")}; select one with an execution choice`);
    if (decision.kind === "blocked") unsupported(`Blocked at ${journeyOccurrence(configuration, source).journey} (${source}): ${decision.candidates.map((item) => item.edge).join(", ")}: ${decision.reason}`);
    for (const omitted of decision.excluded) state.notSelected.set(candidateKey(omitted), omitted);
    if (decision.kind === "selected") selected.push(decision.candidate);
  }
  assertNoConflict(model, configuration, selected);
  const ordered = selected.map((candidate) => ({ candidate, key: pathKey(configuration, candidate.source) })).sort((left, right) => left.key.localeCompare(right.key));
  const next = ordered.find((item) => item.key > state.last) ?? ordered[0];
  return next ? { candidate: next.candidate, reason: "round-robin" } : undefined;
}

function assertNoConflict(model: UjgModel, configuration: Configuration, selected: readonly Candidate[]): void {
  const prints = selected.map((candidate) => footprint(model, configuration, candidate));
  for (let left = 0; left < selected.length; left++) {
    const right = prints.findIndex((print, index) => index > left && conflicts(prints[left], print));
    if (right >= 0) unsupported(`Unresolved schedule: ${describe(configuration, selected[left])} and ${describe(configuration, selected[right])} change each other's scope; select one with an execution choice`);
  }
}

function matches(state: State, candidate: Candidate, policy: SchedulePolicy): boolean {
  const choice = policy.choices?.[state.choice];
  return choice !== undefined && candidate.edge === choice.edge && (choice.journey === undefined || journeyOccurrence(state.configuration, candidate.source).journey === choice.journey);
}

/** A subject is a Journey occurrence or a CompositeState occurrence; work inside it is in scope. */
const inScope = (configuration: Configuration, offered: readonly Candidate[], subject: OccurrenceId) =>
  offered.filter((candidate) => ancestry(configuration, candidate.source).some((item) => item.id === subject || item.parentScope === subject));

const isCurrent = (configuration: Configuration, subject: OccurrenceId) =>
  configuration.composites.has(subject) || configuration.journeys.get(subject)?.status === "active";

const subjectName = (configuration: Configuration, subject: OccurrenceId) =>
  configuration.composites.get(subject)?.composite ?? journeyOccurrence(configuration, subject).journey;

const describe = (configuration: Configuration, candidate: Candidate) => `${candidate.edge} at ${journeyOccurrence(configuration, candidate.source).journey} (${candidate.source})`;

/** The configuration without identities, with the policy state that decides what happens next. */
function signature(configuration: Configuration, choice: number, last: string): string {
  const journeys = [...configuration.journeys.values()].map((item) => `${pathKey(configuration, item.id)}=${item.vertex}:${item.entry}:${item.status}`).sort();
  return [choice, last, ...journeys].join("\n");
}
