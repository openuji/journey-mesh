// The built-in Scenario resolver: it expands the selected Scenario and walks each Step's subject in the session of
// its Persona and Touchpoint. A session's first Step enters independently; every later Step must find its subject
// current and not yet experienced, reached by Graph movement. There is no re-entry fallback. Within a Step, the
// progression policy decides what the Step still owes and the scheduling policy orders that work.
import type { JourneySourceReferences } from "@openuji/journey-execution-model";

import { unsupported } from "../../../document.js";
import type { Id, UjgModel } from "../../../model/model.js";
import { assignmentFor } from "../../../semantics/assignment.js";
import type { Candidate } from "../../../semantics/candidates.js";
import { journeyOccurrence, journeyPath, withinScope, type Configuration, type OccurrenceId } from "../../../semantics/configuration.js";
import { kernelView, type KernelView, type OpenRef } from "../../../semantics/kernel.js";
import { maxDepth } from "../../../semantics/scope.js";
import { candidateRef, sessionId, type PathProposal, type ProposedStep, type ResolveInput, type Resolver, type ResolverPolicies, type SessionKey } from "../../resolver.js";
import { occurrenceOnce, type Progression, type TakenMove } from "./progression.js";
import { expandScenario, type ExperienceStep } from "./scenario.js";
import { roundRobin, type Scheduling } from "./scheduling.js";

/**
 * The policy functions a walk runs with. Each reads history only through which current vertex occurrences have moved
 * optionally and which Journey path moved last: the walk's cycle check relies on it.
 */
export type WalkPolicies = Readonly<{ progression: Progression; scheduling: Scheduling }>;

/** The named policies of each slot. */
const policyFunctions = {
  progression: { "occurrence-once": occurrenceOnce },
  scheduling: { "round-robin": roundRobin }
} as const satisfies { [Slot in keyof WalkPolicies]: Readonly<Record<string, WalkPolicies[Slot]>> };
/** The name each slot defaults to, typed as a key of that slot's table so it cannot name a missing policy. */
const defaultPolicies: Readonly<{ [Slot in keyof WalkPolicies]: keyof (typeof policyFunctions)[Slot] }> = Object.freeze({ progression: "occurrence-once", scheduling: "round-robin" });

/** Why the walk of a Step subject stopped: it was left, or it owes nothing more. Neither is joint Graph completion. */
export type Endpoint = "exit" | "quiescent";

export type Walk = Readonly<{
  moves: readonly TakenMove[];
  configuration: Configuration;
  endpoint: Endpoint;
  /** Offered work the progression left aside anywhere in the walk, each once; never counted as covered. */
  omitted: readonly string[];
}>;

export const defaultMaxMoves = 256;

type Session = Readonly<{ key: SessionKey; configuration: Configuration; experienced: ReadonlySet<OccurrenceId> }>;
type Arrival = Readonly<{ key: SessionKey; configuration: Configuration; subject: OccurrenceId; proposed: ProposedStep }>;

/** The Scenario resolver with `selection` over its default policies; an unknown slot or name fails before anything resolves. */
export function scenarioResolver(selection: ResolverPolicies = {}): Resolver {
  for (const [slot, name] of Object.entries(selection)) {
    if (!Object.hasOwn(policyFunctions, slot)) unsupported(`Resolver scenario has no policy ${slot}; its policies are ${Object.keys(policyFunctions).join(", ")}`);
    const names = Object.keys(policyFunctions[slot as keyof WalkPolicies]);
    if (!names.includes(name)) unsupported(`Resolver scenario has no ${slot} policy ${name}; it supports ${names.join(", ")}`);
  }
  const policies = Object.freeze({ ...defaultPolicies, ...selection });
  const bound: WalkPolicies = { progression: policyFunctions.progression[policies.progression], scheduling: policyFunctions.scheduling[policies.scheduling] };
  return Object.freeze({ name: "scenario", policies, resolve: (input: ResolveInput) => [resolveScenario(input, bound)], bind: scenarioResolver });
}

/** D1 and D2: a selected Scenario, or the only root Scenario (one no Step uses as its subject). */
function selectScenario(model: UjgModel, selection: string | undefined): Id {
  if (selection !== undefined) {
    if (model.journeys.has(selection)) unsupported(`select a Scenario; ${selection} is a Journey`);
    if (!model.scenarios.has(selection)) unsupported(`select a Scenario; ${selection} is not a Scenario`);
    return selection;
  }
  const referenced = new Set([...model.steps.values()].filter((step) => step.subjectKind === "scenario").map((step) => step.subject));
  const roots = [...model.scenarios.keys()].filter((id) => !referenced.has(id));
  if (roots.length > 1) unsupported("select a Scenario; root Scenarios have no defined order");
  if (!roots.length) unsupported("document declares no Scenario");
  return roots[0];
}

function resolveScenario(input: ResolveInput, policies: WalkPolicies): PathProposal {
  const { model } = input;
  const scenario = selectScenario(model, input.selection);
  const sessions = new Map<string, Session>();
  const steps: ProposedStep[] = [];
  const notSelected: string[] = [];
  const endpoints: string[] = [];
  for (const step of expandScenario(model, scenario)) {
    const provenance = stepProvenance(step);
    const arrival = arrive(input, sessions, step, provenance);
    const walked = walk(model, arrival.configuration, arrival.subject, policies, defaultMaxMoves, input.kernel);
    steps.push(arrival.proposed, ...walked.moves.map((move): ProposedStep => ({ move: candidateRef(move.candidate), session: arrival.key, provenance })));
    const where = step.scenarioPath.join(" > ");
    notSelected.push(...walked.omitted.map((item) => `${where}: ${item}`));
    endpoints.push(`${where}: ${walked.endpoint}`);
    const previous = sessions.get(sessionId(arrival.key));
    sessions.set(sessionId(arrival.key), { key: arrival.key, configuration: walked.configuration, experienced: new Set([...previous?.experienced ?? [], arrival.subject]) });
  }
  return Object.freeze({ name: scenario, steps: Object.freeze(steps), evidence: { notSelected, endpoints } });
}

/**
 * Moves the subject's active descendants until the subject is left or its progression owes nothing more. Required
 * exit continuations come first, wherever they are in the session. A resolution state met again is a cycle, and the
 * move budget bounds every walk.
 */
export function walk(
  model: UjgModel,
  start: Configuration,
  subject: OccurrenceId,
  policies: WalkPolicies,
  maxMoves = defaultMaxMoves,
  kernel: KernelView = kernelView(model)
): Walk {
  const moves: TakenMove[] = [];
  const omitted = new Set<string>();
  const states = new Set<string>();
  let configuration = start;
  for (;;) {
    const permitted = kernel.permittedMoves(configuration);
    const required = selectRequired(configuration, permitted);
    if (!required && !isCurrent(configuration, subject)) return finishIfComplete(kernel, moves, configuration, "exit", omitted);
    const next = required ? { candidate: required, omitted: [] } : optionalMove(model, configuration, subject, permitted, policies, moves, states, kernel);
    for (const item of next.omitted) omitted.add(item);
    if (!next.candidate) return finishIfComplete(kernel, moves, configuration, "quiescent", omitted);
    if (moves.length >= maxMoves) unsupported(`Walk of ${subjectName(start, subject)} exceeds ${maxMoves} moves`);
    moves.push(Object.freeze({ candidate: next.candidate, before: configuration, required: required !== undefined }));
    configuration = kernel.apply(configuration, next.candidate);
  }
}

const finish = (moves: readonly TakenMove[], configuration: Configuration, endpoint: Endpoint, omitted: ReadonlySet<string>): Walk =>
  Object.freeze({ moves: Object.freeze(moves), configuration, endpoint, omitted: Object.freeze([...omitted]) });

function finishIfComplete(kernel: KernelView, moves: readonly TakenMove[], configuration: Configuration, endpoint: Endpoint, omitted: ReadonlySet<string>): Walk {
  const blocker = kernel.completionBlocker(configuration);
  if (blocker) unsupported(`Step ends with unfinished ${blocker.description}`);
  return finish(moves, configuration, endpoint, omitted);
}

/** The policies' next move from a resolution state the walk has not met before. */
function optionalMove(
  model: UjgModel,
  configuration: Configuration,
  subject: OccurrenceId,
  permitted: readonly Candidate[],
  policies: WalkPolicies,
  history: readonly TakenMove[],
  states: Set<string>,
  kernel: KernelView
) {
  const state = resolutionState(configuration, history);
  if (states.has(state)) {
    const last = history.at(-1)!;
    unsupported(`Cycle: ${last.candidate.edge} at ${journeyOccurrence(last.before, last.candidate.source).journey} (${last.candidate.source}) returns to a resolution state this Step already had; a custom resolver can revisit intentionally`);
  }
  states.add(state);
  const offered = permitted.filter((candidate) => withinScope(configuration, candidate.source, subject));
  const progress = policies.progression(configuration, offered, history);
  return { candidate: policies.scheduling(model, configuration, progress.selected, history, kernel.footprint), omitted: progress.omitted };
}

/**
 * What the policies decide from: the configuration by Journey path, whether each current vertex occurrence has moved
 * optionally in this Step, and the Journey path that moved last. Occurrence identities are no progress.
 */
function resolutionState(configuration: Configuration, history: readonly TakenMove[]): string {
  const optional = history.filter((move) => !move.required);
  const moved = new Set(optional.map((move) => move.candidate.sourceVertex));
  const last = optional.at(-1);
  const journeys = [...configuration.journeys.values()]
    .map((item) => `${journeyPath(configuration, item.id)}=${item.vertex}:${item.entry}:${item.status}:${moved.has(item.vertexOccurrence)}`).sort();
  return [...journeys, `last=${last ? journeyPath(last.before, last.candidate.source) : ""}`].join("\n");
}

/** An already-triggered exit continuation is taken before any other work; several at one source are unresolved. */
function selectRequired(configuration: Configuration, permitted: readonly Candidate[]): Candidate | undefined {
  const required = permitted.filter((candidate) => candidate.required);
  if (!required.length) return undefined;
  const atSource = required.filter((candidate) => candidate.source === required[0].source);
  if (atSource.length > 1) unsupported(`Unresolved exit continuation at ${journeyOccurrence(configuration, required[0].source).journey}: ${atSource.map((item) => item.edge).join(", ")}`);
  if (!atSource[0].supported) unsupported(`Required ${atSource[0].edge} at ${journeyOccurrence(configuration, atSource[0].source).journey} (${atSource[0].source}) is not supported: ${atSource[0].reason}`);
  return atSource[0];
}

const isCurrent = (configuration: Configuration, subject: OccurrenceId) =>
  configuration.composites.has(subject) || configuration.journeys.get(subject)?.status === "active";

const subjectName = (configuration: Configuration, subject: OccurrenceId) =>
  configuration.composites.get(subject)?.composite ?? journeyOccurrence(configuration, subject).journey;


/**
 * Decision 8 provenance. `phaseId` repeats `scenarioId` (D3) for consumers that still read it. Known limitation:
 * excluding a Scenario by `phaseId` excludes only the Steps it directly contains, not Steps of Scenarios it references.
 */
const stepProvenance = (step: ExperienceStep): JourneySourceReferences => ({
  scenarioId: step.scenario, phaseId: step.scenario, scenarioPath: step.scenarioPath, stepId: step.step, effectiveConditions: [...step.effectiveConditions].sort()
});

function arrive(input: ResolveInput, sessions: ReadonlyMap<string, Session>, step: ExperienceStep, provenance: JourneySourceReferences): Arrival {
  const where = step.scenarioPath.join(" > ");
  const current = [...sessions.values()].flatMap((session) => [...session.configuration.composites.values()]
    .filter((composite) => composite.composite === step.subject).map((composite) => ({ session, occurrence: composite.id })));
  const fresh = current.filter((item) => !item.session.experienced.has(item.occurrence));
  if (fresh.length > 1) unsupported(`${where}: ${step.subject} is current in several places; arrival is ambiguous`);
  if (fresh.length === 1) {
    const { session, occurrence } = fresh[0];
    return { key: session.key, configuration: session.configuration, subject: occurrence, proposed: { arrive: { session: session.key, subject: step.subject }, provenance } };
  }
  if (current.length) unsupported(`${where}: ${step.subject} is a retained occurrence already experienced (${current[0].occurrence}); experiencing it again as a new Step is not supported`);
  return independentArrival(input, sessions, step, provenance);
}

function independentArrival(input: ResolveInput, sessions: ReadonlyMap<string, Session>, step: ExperienceStep, provenance: JourneySourceReferences): Arrival {
  const open = rootFor(input.model, step.subject);
  const configuration = input.kernel.open(open);
  const subjects = [...configuration.composites.values()].filter((composite) => composite.composite === step.subject);
  if (subjects.length !== 1) unsupported(`${step.scenarioPath.join(" > ")}: opening ${open.entry} makes ${step.subject} current ${subjects.length} times`);
  const assignment = assignmentFor(input.model, configuration, subjects[0].children, step.subject);
  const key: SessionKey = { personaId: assignment.personaId, touchpointId: assignment.touchpointId };
  if (sessions.has(sessionId(key))) {
    unsupported(`${step.scenarioPath.join(" > ")}: ${step.subject} is not current in the session of ${key.personaId} on ${key.touchpointId}; entering it again independently is not supported`);
  }
  return { key, configuration, subject: subjects[0].id, proposed: { open: { ...open, session: key }, provenance } };
}

/**
 * The root an independent arrival activates to make `subject` current: up through the Journeys that own it, each
 * entered at its JourneyEntry for that vertex, to a root Journey or a CompositeState that no Journey owns.
 */
function rootFor(model: UjgModel, subject: Id): OpenRef {
  const select: Record<Id, Id> = {};
  let vertex = subject;
  for (let depth = 0; depth <= maxDepth; depth++) {
    const journey = model.vertices.get(vertex)!.journey;
    if (journey === undefined) return { entry: vertex, select };
    const entry = entryAt(model, journey, vertex);
    const parents = [...model.vertices.values()].filter((item) => item.kind === "composite" && item.subjourneys.includes(journey));
    if (!parents.length) return { entry, select };
    if (parents.length > 1) unsupported(`${subject}: ${journey} is a child of several CompositeStates; independent arrival needs a selected path`);
    select[journey] = entry;
    vertex = parents[0].id;
  }
  return unsupported(`${subject}: independent arrival exceeds ${maxDepth} levels`);
}

function entryAt(model: UjgModel, journeyId: Id, vertex: Id): Id {
  const journey = model.journeys.get(journeyId)!;
  const entries = journey.entries.filter((id) => model.entries.get(id)!.state === vertex);
  if (entries.length === 1) return entries[0];
  if (entries.length > 1 && journey.defaultEntry !== undefined && entries.includes(journey.defaultEntry)) return journey.defaultEntry;
  if (entries.length > 1) unsupported(`Several entries of ${journeyId} reach ${vertex}; independent arrival needs a selected entry`);
  return unsupported(`${vertex} is not the State of any JourneyEntry of ${journeyId}; it is reached only by movement, not by independent arrival`);
}
