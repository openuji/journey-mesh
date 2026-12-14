// The built-in Scenario resolver: it expands the selected Scenario and walks each Step's subject in the session of
// its Persona and Touchpoint. A session's first Step enters independently; every later Step must find its subject
// current and not yet experienced, reached by Graph movement. There is no re-entry fallback. Within a Step, Condition
// eligibility is evaluated over permitted candidates before progression decides what the Step still owes and
// scheduling orders that work.
import type { JourneySourceReferences } from "@journey-mesh/execution-model";

import { unsupported } from "../../../errors.js";
import { candidateKey, compareCandidates } from "../../../graph/candidates.js";
import { compositeOccurrences, journeyOccurrence, journeyPath, type Configuration, type OccurrenceId } from "../../../graph/configuration.js";
import { holdersOf } from "../../../graph/model.js";
import { maxDepth, type OpenRef } from "../../../graph/scope.js";
import type { UjgModel } from "../../../model/model.js";
import { emptyConditionContext, evaluateEligibility, type ConditionContext } from "../../../modules/condition.js";
import type { Id } from "../../../modules/core.js";
import { expandScenario, selectScenario, type ExperienceStep } from "../../../modules/scenario.js";
import { assignmentFor } from "../../../surface/assignment.js";
import { stepCandidates, stepProvenance, subjectAfter, subjectArrivals, type ScenarioAuthority } from "../../authority.js";
import { conditionContextFor } from "../../conditions.js";
import { createKernel, type Candidate, type KernelView } from "../../kernel.js";
import { candidateRef, sessionId, type PathProposal, type ProposedStep, type ResolveInput, type Resolver, type ResolverPolicies, type SessionKey } from "../../resolver.js";
import { incomingCrossings, occurrenceOnce, type Progression, type TakenMove } from "./progression.js";
import { memberRequirements, witnessedRequirements, type MemberRequirement } from "../../members.js";
import { recognizedContext } from "../../recognition.js";
import { memberKey } from "../../../graph/concrete.js";
import { memberPlanner, requiredDestination } from "./members.js";
import { scenarioMemberOptions } from "./options.js";
import { roundRobin, type FootprintReader, type Scheduling } from "./scheduling.js";

/**
 * The policy functions a walk runs with. Each reads history only through which current vertex occurrences have moved
 * optionally, any incoming bidirectional crossing that entered a live vertex occurrence, and which Journey path moved
 * last: the walk's cycle check relies on it.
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

/** Validate Scenario policy slot and policy names before constructing a resolver or normalizing assumptions. */
export function validateScenarioPolicies(selection: ResolverPolicies): void {
  for (const [slot, name] of Object.entries(selection)) {
    if (!Object.hasOwn(policyFunctions, slot)) unsupported(`Resolver scenario has no policy ${slot}; its policies are ${Object.keys(policyFunctions).join(", ")}`);
    const names = Object.keys(policyFunctions[slot as keyof WalkPolicies]);
    if (!names.includes(name)) unsupported(`Resolver scenario has no ${slot} policy ${name}; it supports ${names.join(", ")}`);
  }
}

/** The Scenario resolver with `selection` over its default policies; an unknown slot or name fails before anything resolves. */
export function scenarioResolver(selection: ResolverPolicies = {}, authority?: ScenarioAuthority): Resolver {
  validateScenarioPolicies(selection);
  const policies = Object.freeze({ ...defaultPolicies, ...selection });
  const bound: WalkPolicies = { progression: policyFunctions.progression[policies.progression], scheduling: policyFunctions.scheduling[policies.scheduling] };
  return Object.freeze({
    name: "scenario",
    policies,
    resolve: (input: ResolveInput) => [resolveScenario(input, bound, authority)],
    bind: (next: ResolverPolicies) => scenarioResolver(next, authority)
  });
}

function resolveScenario(input: ResolveInput, policies: WalkPolicies, authority?: ScenarioAuthority): PathProposal {
  const { model } = input;
  const scenario = authority ? authority.scenario : selectScenario(model, input.selection);
  const expanded = authority ? authority.steps : expandScenario(model.scenario, scenario);
  const fixtures = authority?.members ?? scenarioMemberOptions(model, input.options);
  const witnessed = new Set<string>();
  const sessions = new Map<string, Session>();
  const steps: ProposedStep[] = [];
  const notSelected: string[] = [];
  const endpoints: string[] = [];
  for (const step of expanded) {
    const context = conditionContextFor(step, authority?.assumptions);
    const provenance = stepProvenance(step);
    const arrival = arrive(input, sessions, step, provenance);
    const requirements = memberRequirements(model, step.effectiveConditions, fixtures);
    const walked = walk(model, arrival.configuration, arrival.subject, policies, defaultMaxMoves, input.kernel, context, requirements);
    const stepWitnesses = [...walked.moves.map((move) => move.before), walked.configuration].flatMap((configuration) => witnessedRequirements(model, input.kernel.representation.recognition, configuration, requirements));
    for (const id of stepWitnesses) witnessed.add(id);
    for (const id of step.effectiveConditions) if (model.observability.observableConditions.has(id) && !stepWitnesses.includes(id)) unsupported(`${step.step}: unresolved ObservableCondition ${id}; no qualifying member was established`);
    steps.push(arrival.proposed, ...walked.moves.map((move): ProposedStep => ({ move: candidateRef(move.candidate), session: arrival.key, provenance })));
    const where = step.scenarioPath.join(" > ");
    notSelected.push(...walked.omitted.map((item) => `${where}: ${item}`));
    endpoints.push(`${where}: ${walked.endpoint}`);
    const previous = sessions.get(sessionId(arrival.key));
    sessions.set(sessionId(arrival.key), { key: arrival.key, configuration: walked.configuration, experienced: new Set([...previous?.experienced ?? [], arrival.subject]) });
  }
  for (const fixture of fixtures) if (!witnessed.has(fixture.id)) unsupported(`Unreachable fixture member requirement ${fixture.id}`);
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
  kernel: KernelView = createKernel(model),
  context: ConditionContext = emptyConditionContext,
  requirements: readonly MemberRequirement[] = []
): Walk {
  const moves: TakenMove[] = [];
  const omitted = new Set<string>();
  const states = new Set<string>();
  const memberWork = memberPlanner(model, kernel, requirements, context);
  let configuration = start;
  for (;;) {
    const candidates = stepCandidates(configuration, kernel.permittedMoves(configuration), subject);
    const recognized = recognizedContext(model, kernel.representation.recognition, configuration, candidates, context);
    const required = selectRequired(configuration, candidates, recognized, kernel, requirements);
    if (!required && !isCurrent(configuration, subject)) return finishIfComplete(kernel, moves, configuration, "exit", omitted);
    const member = required ? undefined : memberWork(configuration, candidates);
    const directed = required ?? member?.selected;
    const next = directed ? { candidate: eligibleDirected(candidates, recognized, directed), omitted: [] } : optionalMove(configuration, member!.offered, policies, moves, states, kernel, recognized);
    for (const item of next.omitted) omitted.add(item);
    if (!next.candidate) return finishIfComplete(kernel, moves, configuration, "quiescent", omitted);
    if (moves.length >= maxMoves) unsupported(`Walk of ${subjectName(start, subject)} exceeds ${maxMoves} moves`);
    moves.push(Object.freeze({ candidate: next.candidate, before: configuration, required: required !== undefined }));
    configuration = kernel.apply(configuration, next.candidate);
    subject = subjectAfter(configuration, next.candidate, subject);
  }
}

function eligibleDirected(candidates: readonly Candidate[], context: ConditionContext, selected: Candidate): Candidate {
  const evaluated = evaluateEligibility(candidates, context);
  if (evaluated.diagnostics.length) unsupported(evaluated.diagnostics[0]!.message);
  const eligible = new Map(evaluated.eligible.map((item) => [candidateKey(item.candidate), item.candidate]));
  return validateProgressionSelection([selected], eligible)[0]!;
}

const finish = (moves: readonly TakenMove[], configuration: Configuration, endpoint: Endpoint, omitted: ReadonlySet<string>): Walk =>
  Object.freeze({ moves: Object.freeze(moves), configuration, endpoint, omitted: Object.freeze([...omitted]) });

function finishIfComplete(kernel: KernelView, moves: readonly TakenMove[], configuration: Configuration, endpoint: Endpoint, omitted: ReadonlySet<string>): Walk {
  const blocker = kernel.completionBlocker(configuration);
  if (blocker) unsupported(`Step ends with unfinished ${blocker.description}`);
  return finish(moves, configuration, endpoint, omitted);
}

function validateProgressionSelection(selected: readonly Candidate[], eligibleByKey: ReadonlyMap<string, Candidate>): readonly Candidate[] {
  const canonical: Candidate[] = [];
  const seen = new Set<string>();
  for (const item of selected) {
    const key = candidateKey(item);
    const valid = eligibleByKey.get(key);
    if (!valid) unsupported(`Progression policy selected ${item.edge} at ${item.source}, which is not an eligible kernel candidate`);
    if (seen.has(key)) unsupported(`Progression policy selected duplicate candidate ${valid.edge} at ${valid.source}`);
    if (!valid.resolvable) unsupported(`Progression policy selected unsupported candidate ${valid.edge} at ${valid.source}: ${valid.reason ?? "unsupported movement"}`);
    seen.add(key);
    canonical.push(valid);
  }
  return canonical;
}

function selectScheduled(
  configuration: Configuration,
  selected: readonly Candidate[],
  history: readonly TakenMove[],
  scheduling: Scheduling,
  footprint: FootprintReader
): Candidate | undefined {
  const picked = scheduling(configuration, selected, history, footprint);
  if (!selected.length) {
    if (picked !== undefined) unsupported(`Scheduling policy selected ${picked.edge} when progression selected no work`);
    return undefined;
  }
  if (picked === undefined) unsupported("Scheduling policy dropped selected work by returning no candidate");
  const key = candidateKey(picked);
  const canonical = selected.find((item) => candidateKey(item) === key);
  if (!canonical) unsupported(`Scheduling policy selected ${picked.edge} at ${picked.source}, which was not selected by progression`);
  return canonical;
}

/** The policies' next move among the Step's candidates, from a resolution state the walk has not met before. */
function optionalMove(
  configuration: Configuration,
  candidates: readonly Candidate[],
  policies: WalkPolicies,
  history: readonly TakenMove[],
  states: Set<string>,
  kernel: KernelView,
  context: ConditionContext
) {
  const state = resolutionState(configuration, history);
  if (states.has(state)) {
    const last = history.at(-1)!;
    unsupported(`Cycle: ${last.candidate.edge} at ${journeyOccurrence(last.before, last.candidate.source).journey} (${last.candidate.source}) returns to a resolution state this Step already had; a custom resolver can revisit intentionally`);
  }
  states.add(state);
  const evaluated = evaluateEligibility(candidates, context);
  if (evaluated.diagnostics.length) unsupported(evaluated.diagnostics[0]!.message);
  const eligibleByKey = new Map(evaluated.eligible.map((item) => [candidateKey(item.candidate), item.candidate]));
  const unresolvedReasons = new Map(evaluated.unresolved.map((item) => [candidateKey(item.candidate), item.reason]));
  const possible = [...eligibleByKey.values(), ...evaluated.unresolved.map((item) => item.candidate)].sort(compareCandidates);
  const progress = policies.progression(configuration, possible, history, unresolvedReasons);
  const selected = validateProgressionSelection(progress.selected, eligibleByKey);
  return { candidate: selectScheduled(configuration, selected, history, policies.scheduling, kernel.footprint), omitted: progress.omitted };
}

/**
 * What the policies decide from: the configuration by Journey path, whether each current vertex occurrence has moved
 * optionally in this Step, any incoming bidirectional crossing (edge and direction) that entered that vertex
 * occurrence, and the Journey path that moved last. Occurrence identities are no progress.
 */
function resolutionState(configuration: Configuration, history: readonly TakenMove[]): string {
  const optional = history.filter((move) => !move.required);
  const moved = new Set(optional.map((move) => move.candidate.sourceVertex));
  const incoming = incomingCrossings(configuration, history);
  const last = optional.at(-1);
  const journeys = [...configuration.journeys.values()]
    .map((item) => {
      const crossed = incoming.get(item.vertexOccurrence);
      const via = crossed ? `${crossed.edge}\u0000${crossed.direction}` : "";
      return `${journeyPath(configuration, item.id)}=${item.vertex}:${item.entry}:${item.status}:${memberKey(item.member)}:${moved.has(item.vertexOccurrence)}:${via}`;
    }).sort();
  return [...journeys, `last=${last ? journeyPath(last.before, last.candidate.source) : ""}`].join("\n");
}

/** An already-triggered exit continuation is taken before any other work; eligibility and ambiguity fail closed. */
function selectRequired(configuration: Configuration, candidates: readonly Candidate[], context: ConditionContext, kernel: KernelView, requirements: readonly MemberRequirement[]): Candidate | undefined {
  const required = candidates.filter((candidate) => candidate.required);
  if (!required.length) return undefined;
  const evaluated = evaluateEligibility(required, context);
  if (evaluated.diagnostics.length) unsupported(evaluated.diagnostics[0]!.message);
  const journey = journeyOccurrence(configuration, required[0]!.source).journey;
  if (!evaluated.eligible.length) unsupported(`No eligible required exit continuation at ${journey}: ${required.map((item) => item.edge).join(", ")}`);
  const chosen = requiredDestination(kernel.representation.recognition, evaluated.eligible.map((item) => item.candidate), requirements);
  if (!chosen.resolvable) unsupported(`Required ${chosen.edge} at ${journey} (${chosen.source}) is not supported: ${chosen.reason}`);
  return chosen;
}

const isCurrent = (configuration: Configuration, subject: OccurrenceId) =>
  configuration.composites.has(subject) || configuration.journeys.get(subject)?.status === "active";

const subjectName = (configuration: Configuration, subject: OccurrenceId) =>
  configuration.composites.get(subject)?.composite ?? journeyOccurrence(configuration, subject).journey;

function arrive(input: ResolveInput, sessions: ReadonlyMap<string, Session>, step: ExperienceStep, provenance: JourneySourceReferences): Arrival {
  const where = step.scenarioPath.join(" > ");
  const { current, fresh } = subjectArrivals(sessions.values(), step.subject, (session) => session.experienced);
  if (fresh.length > 1) unsupported(`${where}: ${step.subject} is current in several places; arrival is ambiguous`);
  if (fresh.length === 1) {
    const { session, occurrence } = fresh[0]!;
    return { key: session.key, configuration: session.configuration, subject: occurrence, proposed: { arrive: { session: session.key, subject: step.subject }, provenance } };
  }
  if (current.length) unsupported(`${where}: ${step.subject} is a retained occurrence already experienced (${current[0]!.occurrence}); experiencing it again as a new Step is not supported`);
  return independentArrival(input, sessions, step, provenance);
}

function independentArrival(input: ResolveInput, sessions: ReadonlyMap<string, Session>, step: ExperienceStep, provenance: JourneySourceReferences): Arrival {
  const open = rootFor(input.model, step.subject);
  const configuration = input.kernel.open(open);
  const subjects = compositeOccurrences(configuration, step.subject);
  if (subjects.length !== 1) unsupported(`${step.scenarioPath.join(" > ")}: opening ${open.entry} makes ${step.subject} current ${subjects.length} times`);
  const assignment = assignmentFor(input.model, configuration, subjects[0]!.children, step.subject);
  const key: SessionKey = { personaId: assignment.personaId, touchpointId: assignment.touchpointId };
  if (sessions.has(sessionId(key))) {
    unsupported(`${step.scenarioPath.join(" > ")}: ${step.subject} is not current in the session of ${key.personaId} on ${key.touchpointId}; entering it again independently is not supported`);
  }
  return { key, configuration, subject: subjects[0]!.id, proposed: { open: { ...open, session: key }, provenance } };
}

/**
 * The root an independent arrival activates to make `subject` current: up through the Journeys that own it, each
 * entered at its JourneyEntry for that vertex, to a root Journey or a CompositeState that no Journey owns.
 */
function rootFor(model: UjgModel, subject: Id): OpenRef {
  const select: Record<Id, Id> = {};
  let vertex = subject;
  for (let depth = 0; depth <= maxDepth; depth++) {
    const journey = model.graph.vertices.get(vertex)!.journey;
    if (journey === undefined) return { entry: vertex, select };
    const entry = entryAt(model, journey, vertex);
    const parents = holdersOf(model.graph, journey);
    if (!parents.length) return { entry, select };
    if (parents.length > 1) unsupported(`${subject}: ${journey} is a child of several CompositeStates; independent arrival needs a selected path`);
    select[journey] = entry;
    vertex = parents[0]!.id;
  }
  return unsupported(`${subject}: independent arrival exceeds ${maxDepth} levels`);
}

function entryAt(model: UjgModel, journeyId: Id, vertex: Id): Id {
  const journey = model.graph.journeys.get(journeyId)!;
  const entries = journey.entries.filter((id) => model.graph.entries.get(id)!.state === vertex);
  if (entries.length === 1) return entries[0]!;
  if (entries.length > 1 && journey.defaultEntry !== undefined && entries.includes(journey.defaultEntry)) return journey.defaultEntry;
  if (entries.length > 1) unsupported(`Several entries of ${journeyId} reach ${vertex}; independent arrival needs a selected entry`);
  return unsupported(`${vertex} is not the State of any JourneyEntry of ${journeyId}; it is reached only by movement, not by independent arrival`);
}
