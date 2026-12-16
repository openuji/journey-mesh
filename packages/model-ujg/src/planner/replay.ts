// The core every resolver goes through: replay each proposal from an empty configuration per session, accept
// only current structurally permitted candidates, take required exit continuations at once, observe every current leaf at each
// stable configuration, and decide the one physical entry opening of each independent arrival.
// Scenario-specific Step authority, Condition eligibility and conditional coverage run only when the compiler supplies
// explicit Scenario authority; non-Scenario resolvers replay strictly over structural Graph semantics.
import type { JourneySourceReferences } from "@journey-mesh/execution-model";

import { unsupported } from "../errors.js";
import { collectionOf } from "../graph/model.js";
import { candidateKey } from "../graph/candidates.js";
import { activeJourneys, compositeOccurrences, journeyOccurrence, journeyPath, nestedIn, withinScope, type CompositeOccurrence, type Configuration, type JourneyOccurrence, type OccurrenceId } from "../graph/configuration.js";
import { suspensionsOf } from "../graph/invocation.js";
import { sameScope, scopeOf } from "../graph/position.js";
import type { UjgModel } from "../model/model.js";
import { eligibilityOf, evaluateEligibility, type ConditionContext, type EligibilityBasis, type EligibilityResult } from "../modules/condition.js";
import type { Id } from "../modules/core.js";
import type { Instruction } from "../instruction.js";
import { entryBindingsOf } from "../modules/entry-binding.js";
import type { ExperienceStep } from "../modules/scenario.js";
import { assignmentFor } from "../surface/assignment.js";
import type { ReplayedMove } from "./checks.js";
import { conditionContextFor, formatPremises } from "./conditions.js";
import { describeConditionExcluded, describeOmitted, notReached, scopeLeftBy, unverifiedRetention, type ScopeClassification } from "./evidence.js";
import { describeFrontier, frontierOf, movementFrontier, sameFrontier, type Frontier } from "./frontier.js";
import type { HistoryRecord, ResolutionHistory } from "./history.js";
import { createKernel, type Candidate, type SemanticKernel } from "./kernel.js";
import { sessionId, type CompletionMode, type ConcreteFrontier, type PathProposal, type ProposedStep, type Resolver, type SessionKey } from "./resolver.js";
import { scenarioProvenanceKeys, stepCandidates, stepProvenance, stepRequirements, subjectAfter, withinSubject, subjectArrivals, type ScenarioAuthority } from "./authority.js";
import { witnessedRequirements, assertMemberProgress } from "./members.js";
import { recognizedContext } from "./recognition.js";
import { instructionFor } from "./instructions.js";
import { checkpoint, type PlannedInstruction, type ResolvedMove } from "./walk.js";

export type { ReplayedMove } from "./checks.js";

export type ReplayedInstruction = PlannedInstruction & Readonly<{
  session: SessionKey;
  references: JourneySourceReferences;
  opensEntry: boolean;
  /** The frame entry to open, when it is not the instruction's own entry. Only with `opensEntry`. */
  entryOpening?: Id;
}>;

export type Replay = Readonly<{
  instructions: readonly ReplayedInstruction[];
  moves: readonly ReplayedMove[];
  evidence: JourneySourceReferences;
  executionProblems: readonly string[];
  /** What each instruction did, kept so that a later resolution can show it continues this one. */
  history: ResolutionHistory;
  /** Present when the resolution ended where concrete information is missing: the path is a prefix, not a plan. */
  frontier?: ConcreteFrontier;
}>;

/** The most proposals plus proposed steps one replay accepts. It bounds the work returned, not the time to return it. */
export const replayLimit = 4096;

/** Replay-owned plan evidence keys; rejected from resolver proposals even when omitted from emitted output. */
const replayEvidenceKeys = { scopeLeft: true, conditionExcluded: true, unverifiedRetention: true, unobserved: true, activeInvocations: true, notReached: true, representationDisagreements: true } as const;
/** Replay-derived movement provenance keys; never accepted from any resolver's step provenance. */
const derivedMoveKeys = { executionProblem: true, concrete: true, conditionPremises: true, guardCondition: true, conditionSets: true, eligibilityBasis: true } as const;

type MutableReplayedMove = { -readonly [K in keyof ReplayedMove]: ReplayedMove[K] };

type SessionScenarioState = {
  step: ExperienceStep;
  subjectOccurrence: OccurrenceId;
  context: ConditionContext;
  provenance: JourneySourceReferences;
  experienced: Set<OccurrenceId>;
  witnessed: Set<Id>;
};

type Session = {
  key: SessionKey;
  /** Monotonic identity of this opened session configuration, incremented on every `open`. */
  instance: number;
  configuration: Configuration;
  /** The configuration at the last checkpoint. */
  observed?: Configuration;
  /** Whether any instruction has been emitted for this session instance. */
  emitted: boolean;
  /** Active leaf Journey occurrences awaiting required observation at the next stable checkpoint. */
  pendingObservations: Set<OccurrenceId>;
  /** Vertex occurrences already observed since the last movement in this session (avoids duplicates while keeping source confirmation). */
  observedSinceMove: Set<OccurrenceId>;
  /** Vertex occurrences observed at least once in this session instance, for `unobserved` evidence. */
  everObserved: Set<OccurrenceId>;
  /** Indices into `Replayer.moves` waiting for this session's next checkpoint. */
  pendingMoves: number[];
  provenance: JourneySourceReferences;
  /** The opening the session's next operation performs, set by an independent arrival. */
  opening?: Readonly<{ entry?: Id }>;
  /** Bound Scenario Step authority for this session; absent for non-Scenario resolvers. */
  scenario?: SessionScenarioState;
};

type Replayer = {
  model: UjgModel;
  kernel: SemanticKernel;
  resolver: string;
  /** The resolver and its effective policies, on every operation. */
  stamp: JourneySourceReferences;
  scenario?: ScenarioAuthority;
  completion: CompletionMode;
  nextStepIndex: number;
  proposalIndex: number;
  proposal: string;
  nextSessionInstance: number;
  sessions: Map<string, Session>;
  instructions: ReplayedInstruction[];
  history: HistoryRecord[];
  moves: MutableReplayedMove[];
  checkpoints: number;
  scopeLeft: string[];
  conditionExcluded: string[];
  seenExclusions: Set<string>;
  unverified: string[];
  unobserved: string[];
  seenUnobserved: Set<string>;
  activeInvocations: string[];
  discovered: Set<Id>;
  memberWitnesses: Set<Id>;
  executionProblems: string[];
};

export function replay(
  model: UjgModel,
  resolver: Pick<Resolver, "name" | "policies">,
  proposals: readonly PathProposal[],
  kernel: SemanticKernel = createKernel(model),
  scenario?: ScenarioAuthority,
  completion: CompletionMode = "reject-active-invocations"
): Replay {
  const steps = proposals.reduce((total, proposal) => total + proposal.steps.length, 0);
  if (proposals.length + steps > replayLimit) unsupported(`Resolver ${resolver.name}: ${proposals.length} proposals with ${steps} steps exceed the replay limit of ${replayLimit}`);
  const state: Replayer = {
    model, kernel, resolver: resolver.name, stamp: stampOf(resolver), scenario, completion, nextStepIndex: 0,
    proposalIndex: 0, proposal: "", nextSessionInstance: 0, sessions: new Map(), instructions: [], history: [], moves: [],
    checkpoints: 0, scopeLeft: [], conditionExcluded: [], seenExclusions: new Set(), unverified: [], unobserved: [], seenUnobserved: new Set(), activeInvocations: [], discovered: new Set(), memberWitnesses: new Set(), executionProblems: []
  };
  if (scenario) assertScenarioProposalShape(state, proposals, scenario);
  for (const [index, proposal] of proposals.entries()) {
    state.proposalIndex = index;
    state.proposal = proposal.name;
    for (const step of proposal.steps) replayStep(state, step);
    if (proposal.frontier && index < proposals.length - 1) reject(state, "a frontier ends the resolution, but another proposal follows it");
    if (proposal.frontier) assertFrontier(state, proposal.frontier);
    else finishProposal(state);
  }
  const moves = Object.freeze(state.moves.map((item) => Object.freeze({ ...item })));
  const frontier = proposals.at(-1)?.frontier;
  return Object.freeze({
    instructions: Object.freeze(state.instructions), moves, executionProblems: Object.freeze(state.executionProblems), history: Object.freeze(state.history),
    evidence: { ...resolverEvidence(state, proposals), ...ownEvidence(state) }, ...(frontier ? { frontier } : {})
  });
}

function ownEvidence(state: Replayer): JourneySourceReferences {
  const { disagreements } = state.kernel.representation;
  return {
    scopeLeft: state.scopeLeft,
    ...(disagreements.length ? { representationDisagreements: disagreements } : {}),
    ...(state.conditionExcluded.length ? { conditionExcluded: state.conditionExcluded } : {}),
    unverifiedRetention: state.unverified,
    ...(state.unobserved.length ? { unobserved: state.unobserved } : {}),
    ...(state.activeInvocations.length ? { activeInvocations: state.activeInvocations } : {}),
    notReached: notReached(state.model, state.discovered)
  };
}

function assertScenarioProposalShape(state: Replayer, proposals: readonly PathProposal[], scenario: ScenarioAuthority): void {
  if (proposals.length !== 1) unsupported(`Resolver ${state.resolver}: Scenario replay expects 1 proposal, got ${proposals.length}`);
  if (proposals[0]!.name !== scenario.scenario) {
    unsupported(`Resolver ${state.resolver} proposal ${proposals[0]!.name}: proposal name does not match selected Scenario ${scenario.scenario}`);
  }
}

/**
 * The proposals' evidence, the lists under one key concatenated in proposal order. Evidence belongs to its producer:
 * a resolver's explains its decisions and never takes a key of what replay derives itself.
 */
function resolverEvidence(state: Replayer, proposals: readonly PathProposal[]): Record<string, string[]> {
  const evidence: Record<string, string[]> = {};
  for (const proposal of proposals) {
    state.proposal = proposal.name;
    for (const [key, items] of Object.entries(proposal.evidence ?? {})) {
      if (Object.hasOwn(replayEvidenceKeys, key)) reject(state, `evidence ${key} is replay's own, not a resolver's`);
      if (!Array.isArray(items) || !items.every((item) => typeof item === "string")) reject(state, `evidence ${key} must be a list of strings`);
      evidence[key] = [...evidence[key] ?? [], ...items];
    }
  }
  return evidence;
}

function replayStep(state: Replayer, step: ProposedStep): void {
  if ("open" in step) return open(state, step);
  if ("arrive" in step) return arrive(state, step);
  if ("observe" in step) return observeExplicit(state, step);
  return move(state, step);
}

const reject = (state: Replayer, message: string): never => unsupported(`Resolver ${state.resolver} proposal ${state.proposal}: ${message}`);

function stampOf(resolver: Pick<Resolver, "name" | "policies">): JourneySourceReferences {
  const policies = Object.entries(resolver.policies ?? {}).map(([slot, value]) => `${slot}=${value}`).sort();
  return { resolver: resolver.name, ...(policies.length ? { resolverPolicies: policies } : {}) };
}

function sameStringList(actual: unknown, expected: readonly string[]): boolean {
  return Array.isArray(actual) && actual.length === expected.length && actual.every((item, index) => item === expected[index]);
}

function assertNoDerivedKeys(state: Replayer, provenance: JourneySourceReferences | undefined): void {
  if (!provenance) return;
  for (const key of Object.keys(provenance)) {
    if (Object.hasOwn(derivedMoveKeys, key)) reject(state, `provenance ${key} is replay-derived, not a resolver's`);
  }
}

function assertExtensionProvenance(state: Replayer, provenance: JourneySourceReferences | undefined): void {
  assertNoDerivedKeys(state, provenance);
  if (!provenance) return;
  for (const key of Object.keys(provenance)) {
    if (Object.hasOwn(scenarioProvenanceKeys, key)) reject(state, `provenance ${key} requires Scenario authority`);
  }
}

const sameProvenanceValue = (actual: unknown, expected: string | readonly string[]) =>
  typeof expected === "string" ? actual === expected : sameStringList(actual, expected);

function assertScenarioArrivalProvenance(state: Replayer, provenance: JourneySourceReferences | undefined, expected: ExperienceStep): void {
  assertNoDerivedKeys(state, provenance);
  if (!provenance) reject(state, `missing Scenario provenance for ${expected.scenarioPath.join(" > ")}`);
  for (const [key, value] of Object.entries(stepProvenance(expected))) {
    if (!Object.hasOwn(provenance!, key) || !sameProvenanceValue(provenance![key], value)) {
      reject(state, `Scenario provenance ${key} does not match expected Step ${expected.scenarioPath.join(" > ")}`);
    }
  }
}

function assertScenarioMoveProvenance(state: Replayer, provenance: JourneySourceReferences | undefined, active: ExperienceStep): void {
  assertNoDerivedKeys(state, provenance);
  if (!provenance) return;
  for (const [key, value] of Object.entries(stepProvenance(active))) {
    if (Object.hasOwn(provenance, key) && !sameProvenanceValue(provenance[key], value)) {
      reject(state, `move cannot change Scenario Step authority (${key} does not match ${active.scenarioPath.join(" > ")})`);
    }
  }
}

/** The Condition context and authoritative provenance replay binds for an expanded Step, from its own authority. */
function stepAuthority(state: Replayer, step: ExperienceStep): Pick<SessionScenarioState, "context" | "provenance"> {
  const context = conditionContextFor(step, state.scenario!.assumptions);
  const premises = formatPremises(context.assumptions);
  return { context, provenance: Object.freeze({ ...stepProvenance(step), ...(premises.length ? { conditionPremises: premises } : {}) }) };
}

function nextExpectedStep(state: Replayer, action: string): ExperienceStep {
  const expected = state.scenario!.steps[state.nextStepIndex];
  if (!expected) reject(state, `${action} after all expanded Scenario Steps were already visited`);
  return expected;
}

/** Open sessions with an unfinished kernel blocker (a required continuation or an active scope constraint). */
const sessionBlockers = (state: Replayer) => [...state.sessions.values()].flatMap((session) => {
  const blocker = state.kernel.completionBlocker(session.configuration);
  return blocker ? [{ session, blocker }] : [];
});

function assertNoRequiredPending(state: Replayer, action: string): void {
  const required = sessionBlockers(state).find((item) => item.blocker.kind === "required");
  if (required) reject(state, `${action} before ${required.blocker.description} in ${sessionId(required.session.key)}`);
}

function assertNoActiveInvocations(state: Replayer, action: string): void {
  const constrained = sessionBlockers(state).find((item) => item.blocker.kind === "constraint");
  if (constrained) reject(state, `${action} while ${constrained.blocker.description} is active in ${sessionId(constrained.session.key)}`);
}

function assertNothingPending(state: Replayer, action: string): void {
  assertNoRequiredPending(state, action);
  assertNoActiveInvocations(state, action);
}

function recordDiscovered(state: Replayer, configuration: Configuration): void {
  for (const item of state.kernel.candidates(configuration)) state.discovered.add(item.edge);
}

function recordExclusions(
  state: Replayer,
  session: Session,
  configuration: Configuration,
  active: SessionScenarioState,
  eligibility: EligibilityResult
): void {
  const where = active.step.scenarioPath.join(" > ");
  for (const entry of eligibility.excluded) {
    const dedup = JSON.stringify([state.proposalIndex, session.instance, candidateKey(entry.candidate), active.step.scenarioPath]);
    if (state.seenExclusions.has(dedup)) continue;
    state.seenExclusions.add(dedup);
    state.conditionExcluded.push(describeConditionExcluded(where, configuration, entry));
  }
}

function harvestScopedExclusions(
  state: Replayer,
  session: Session,
  active: SessionScenarioState,
  excludeScope?: OccurrenceId
): void {
  const scoped = stepCandidates(session.configuration, state.kernel.permittedMoves(session.configuration), active.subjectOccurrence)
    .filter((item) => excludeScope === undefined || !withinScope(session.configuration, item.source, excludeScope));
  if (!scoped.length) return;
  const eligibility = evaluateEligibility(scoped, recognizedContext(state.model, state.kernel.representation.recognition, session.configuration, scoped, active.context));
  if (eligibility.diagnostics.length) reject(state, eligibility.diagnostics[0]!.message);
  recordExclusions(state, session, session.configuration, active, eligibility);
}

/** Validate conflicts and capture quiescent exclusions of the Step that is ending before advancing to the next Step. */
function harvestActiveScenarioStep(state: Replayer, excludeSession?: Session, excludeScope?: OccurrenceId): void {
  if (!state.scenario || state.nextStepIndex === 0) return;
  const currentStep = state.scenario.steps[state.nextStepIndex - 1];
  const session = [...state.sessions.values()].find((item) => item.scenario?.step === currentStep);
  if (!session?.scenario) return;
  for (const id of session.scenario.step.effectiveConditions) {
    if (state.model.observability.observableConditions.has(id) && !session.scenario.witnessed.has(id)) reject(state, `unresolved ObservableCondition ${id}: no qualifying member was established`);
  }
  harvestScopedExclusions(state, session, session.scenario, session === excludeSession ? excludeScope : undefined);
}

function assertOpenAssignment(state: Replayer, configuration: Configuration, entry: Id, key: SessionKey): void {
  const leaves = state.kernel.observableLeaves(configuration).map((item) => item.id);
  const assigned = leaves.length ? assignmentFor(state.model, configuration, leaves, entry) : key;
  if (sessionId(assigned) !== sessionId(key)) reject(state, `opens ${entry} for ${sessionId(key)}, but it is assigned to ${sessionId(assigned)}`);
}

function assertScenarioOpenAllowed(state: Replayer, step: Extract<ProposedStep, { open: unknown }>): ExperienceStep {
  const expected = nextExpectedStep(state, `opens ${step.open.entry}`);
  assertScenarioArrivalProvenance(state, step.provenance, expected);
  if (state.sessions.has(sessionId(step.open.session))) {
    reject(state, `opens ${step.open.entry} for ${sessionId(step.open.session)}, which is already open; Scenario arrival cannot reopen a session`);
  }
  return expected;
}

function bindScenarioOpen(
  state: Replayer,
  expected: ExperienceStep,
  entry: Id,
  configuration: Configuration
): SessionScenarioState {
  const matches = compositeOccurrences(configuration, expected.subject);
  if (matches.length !== 1) reject(state, `opens ${entry}, making ${expected.subject} current ${matches.length} times`);
  const subjectOccurrence = matches[0]!.id;
  return { step: expected, subjectOccurrence, ...stepAuthority(state, expected), experienced: new Set([subjectOccurrence]), witnessed: new Set() };
}

function open(state: Replayer, step: Extract<ProposedStep, { open: unknown }>): void {
  const expected = state.scenario ? assertScenarioOpenAllowed(state, step) : undefined;
  if (!state.scenario) assertExtensionProvenance(state, step.provenance);
  const key = step.open.session;
  assertNothingPending(state, `opens ${step.open.entry}`);
  const configuration = state.kernel.open(step.open);
  assertOpenAssignment(state, configuration, step.open.entry, key);
  const scenario = expected ? bindScenarioOpen(state, expected, step.open.entry, configuration) : undefined;
  if (scenario) harvestActiveScenarioStep(state);
  const previous = state.sessions.get(sessionId(key));
  if (previous) recordDiscovered(state, previous.configuration);
  flush(state);
  if (previous) recordUnobserved(state, previous);
  const provenance = scenario ? scenario.provenance : (step.provenance ?? {});
  const session: Session = {
    key, instance: ++state.nextSessionInstance, configuration, emitted: false,
    pendingObservations: new Set(), observedSinceMove: new Set(), everObserved: new Set(), pendingMoves: [],
    provenance, opening: { entry: frameOpening(state.model, configuration) },
    ...(scenario ? { scenario } : {})
  };
  state.sessions.set(sessionId(key), session);
  if (scenario) state.nextStepIndex++;
  recordWitnesses(state, session);
  const leaves = state.kernel.observableLeaves(configuration);
  if (leaves.length === 1) observe(state, session, provenance, leaves);
}

function resolveFreshScenarioSubject(state: Replayer, session: Session, expected: ExperienceStep): OccurrenceId {
  const { current, fresh } = subjectArrivals(state.sessions.values(), expected.subject, (candidate) => candidate.scenario?.experienced);
  if (fresh.length > 1) reject(state, `arrives at ${expected.subject}, which is current in several places`);
  if (!fresh.length) {
    if (current.length) reject(state, `arrives at ${expected.subject}, a retained occurrence already experienced (${current[0]!.occurrence})`);
    reject(state, `arrives at ${expected.subject}, which is not current in ${sessionId(session.key)}`);
  }
  if (fresh[0]!.session !== session) reject(state, `arrives at ${expected.subject} in ${sessionId(session.key)}, but its fresh occurrence is in ${sessionId(fresh[0]!.session.key)}`);
  return fresh[0]!.occurrence;
}

function bindScenarioArrival(
  state: Replayer,
  session: Session,
  step: Extract<ProposedStep, { arrive: unknown }>
): SessionScenarioState {
  const expected = nextExpectedStep(state, `arrives at ${step.arrive.subject}`);
  if (step.arrive.subject !== expected.subject) reject(state, `arrives at ${step.arrive.subject}, expected ${expected.subject}`);
  assertScenarioArrivalProvenance(state, step.provenance, expected);
  const subjectOccurrence = resolveFreshScenarioSubject(state, session, expected);
  return { step: expected, subjectOccurrence, ...stepAuthority(state, expected), experienced: session.scenario?.experienced ?? new Set<OccurrenceId>(), witnessed: new Set() };
}

function commitScenarioArrival(state: Replayer, session: Session, next: SessionScenarioState): void {
  harvestActiveScenarioStep(state, session, next.subjectOccurrence);
  next.experienced.add(next.subjectOccurrence);
  session.scenario = next;
  session.provenance = next.provenance;
  state.nextStepIndex++;
}

function arrive(state: Replayer, step: Extract<ProposedStep, { arrive: unknown }>): void {
  const session = state.sessions.get(sessionId(step.arrive.session));
  if (!session) return reject(state, `arrives at ${step.arrive.subject} in ${sessionId(step.arrive.session)}, which was never opened`);
  if (!state.scenario) assertExtensionProvenance(state, step.provenance);
  assertNothingPending(state, `arrives at ${step.arrive.subject}`);
  const next = state.scenario ? bindScenarioArrival(state, session, step) : undefined;
  if (!next && !compositeOccurrences(session.configuration, step.arrive.subject).length) {
    reject(state, `arrives at ${step.arrive.subject}, which is not current in ${sessionId(session.key)}`);
  }
  flush(state, session);
  if (next) commitScenarioArrival(state, session, next);
  const subjectLeaves = state.kernel.observableLeaves(session.configuration).filter((leaf) =>
    next ? withinScope(session.configuration, leaf.id, next.subjectOccurrence)
      : compositeOccurrences(session.configuration, step.arrive.subject).some((item) => withinScope(session.configuration, leaf.id, item.id)));
  const targets = new Set(session.pendingObservations);
  if (subjectLeaves.length === 1) targets.add(subjectLeaves[0]!.id);
  const provenance = next ? next.provenance : (step.provenance ?? {});
  recordWitnesses(state, session);
  if (targets.size) observe(state, session, provenance, leavesFor(state, session, targets));
}

function activeObservableLeaf(state: Replayer, session: Session, stay: Extract<ProposedStep, { observe: unknown }>["observe"], active?: SessionScenarioState): JourneyOccurrence {
  const leaf = state.kernel.observableLeaves(session.configuration).find((item) => item.id === stay.occurrence);
  if (!leaf || leaf.vertex !== stay.vertex || leaf.vertexOccurrence !== stay.vertexOccurrence) {
    reject(state, `observes ${stay.vertex} at ${stay.occurrence} (${stay.vertexOccurrence}), which is not an active observable State in ${sessionId(stay.session)}`);
  }
  if (active && !withinScope(session.configuration, leaf!.id, active.subjectOccurrence)) {
    reject(state, `observes ${stay.vertex} outside the active Scenario subject ${active.step.subject} (${active.subjectOccurrence})`);
  }
  return leaf!;
}

function observeExplicit(state: Replayer, step: Extract<ProposedStep, { observe: unknown }>): void {
  const stay = step.observe;
  const session = state.sessions.get(sessionId(stay.session));
  if (!session) return reject(state, `observes ${stay.vertex} in ${sessionId(stay.session)}, which was never opened`);
  if (!state.scenario) assertExtensionProvenance(state, step.provenance);
  assertNoRequiredPending(state, `observes ${stay.vertex}`);
  const active = state.scenario ? activeScenarioState(state, session, stay.vertex) : undefined;
  if (active) assertScenarioMoveProvenance(state, step.provenance, active.step);
  const leaf = activeObservableLeaf(state, session, stay, active);
  flush(state, session);
  const targets = new Set(session.pendingObservations);
  if (!session.observedSinceMove.has(leaf.vertexOccurrence)) targets.add(leaf.id);
  recordWitnesses(state, session);
  if (targets.size) observe(state, session, active ? active.provenance : (step.provenance ?? session.provenance), leavesFor(state, session, targets));
}

function assertStructuralPermission(
  state: Replayer,
  session: Session,
  step: Extract<ProposedStep, { move: unknown }>,
  candidate: Candidate | undefined
): Readonly<{ candidate: Candidate; unsupportedReason?: string }> {
  if (!candidate) reject(state, `${step.move.edge} at ${step.move.source} is not a current supported candidate in ${sessionId(session.key)}`);
  const others = sessionBlockers(state).filter((item) => item.session !== session);
  const otherConstraint = others.find((item) => item.blocker.kind === "constraint");
  if (otherConstraint) reject(state, `${step.move.edge} at ${step.move.source} is proposed while ${otherConstraint.blocker.description} is active`);
  const denial = state.kernel.denialFor(session.configuration, candidate!);
  if (denial?.kind === "constraint") reject(state, `${step.move.edge} at ${step.move.source} is proposed while ${denial.description} is active`);
  if (denial?.kind === "not-offered") reject(state, `${step.move.edge} at ${step.move.source} is not a current supported candidate in ${sessionId(session.key)}`);
  const otherRequired = others.find((item) => item.blocker.kind === "required");
  if (otherRequired) reject(state, `${step.move.edge} is proposed while ${otherRequired.blocker.description} is not taken`);
  if (denial?.kind === "required") reject(state, `${step.move.edge} is proposed while ${denial.description} is not taken`);
  return { candidate: candidate!, ...(denial?.kind === "unsupported" ? { unsupportedReason: denial.reason } : {}) };
}

function activeScenarioState(state: Replayer, session: Session, edge: Id): SessionScenarioState {
  const expected = state.nextStepIndex > 0 ? state.scenario!.steps[state.nextStepIndex - 1] : undefined;
  const active = session.scenario;
  if (!active || !expected || active.step !== expected) {
    reject(state, `moves ${edge} under an inactive Scenario Step`);
  }
  return active!;
}

function scenarioMoveBasis(state: Replayer, eligibility: EligibilityResult, candidate: Candidate): EligibilityBasis {
  if (eligibility.diagnostics.length) reject(state, eligibility.diagnostics[0]!.message);
  const classified = eligibilityOf(eligibility, candidate);
  if (classified?.status === "eligible") return classified.basis;
  if (classified?.status === "excluded") reject(state, `${candidate.edge} is excluded under Scenario Conditions (${classified.reason})`);
  if (classified?.status === "unresolved") reject(state, `${candidate.edge} has an unresolved guard (${classified.reason})`);
  return reject(state, `${candidate.edge} is not eligible under Scenario Conditions`);
}

function assertSessionAssignment(state: Replayer, session: Session, configuration: Configuration, edge: Id): void {
  const active = activeJourneys(configuration).map((item) => item.id);
  if (!active.length) return;
  const assigned = assignmentFor(state.model, configuration, active, edge);
  if (sessionId(assigned) !== sessionId(session.key)) reject(state, `moves ${edge} for ${sessionId(session.key)}, but it is assigned to ${sessionId(assigned)}`);
}

function guardProvenance(candidate: Candidate, basis?: EligibilityBasis): JourneySourceReferences {
  if (candidate.guard === undefined) return {};
  return {
    guardCondition: candidate.guard,
    ...(candidate.conditionSets.length ? { conditionSets: candidate.conditionSets } : {}),
    ...(basis === undefined ? {} : { eligibilityBasis: basis })
  };
}

function prepareScenarioMove(
  state: Replayer,
  session: Session,
  step: Extract<ProposedStep, { move: unknown }>,
  before: Configuration,
  candidate: Candidate
): Readonly<{ active: SessionScenarioState; basis: EligibilityBasis; classification: ScopeClassification }> {
  const active = activeScenarioState(state, session, step.move.edge);
  assertScenarioMoveProvenance(state, step.provenance, active.step);
  return { active, ...eligibleMove(state, before, candidate, active) };
}

/** Whether the Step's subject holds the candidate, and the Conditions of its circumstances make it eligible. */
function eligibleMove(state: Replayer, before: Configuration, candidate: Candidate, active: SessionScenarioState): Readonly<{ basis: EligibilityBasis; classification: ScopeClassification }> {
  if (!candidate.required && !withinSubject(before, candidate, active.subjectOccurrence)) {
    reject(state, `${candidate.edge} at ${candidate.source} is outside the active Scenario subject ${active.step.subject} (${active.subjectOccurrence})`);
  }
  const permitted = state.kernel.permittedMoves(before);
  const eligibility = evaluateEligibility(stepCandidates(before, permitted, active.subjectOccurrence), recognizedContext(state.model, state.kernel.representation.recognition, before, permitted, active.context));
  const basis = scenarioMoveBasis(state, eligibility, candidate);
  return { basis, classification: { permittedKeys: new Set(permitted.map(candidateKey)), eligibility } };
}

/** The published provenance of a member crossing or an entry selection. */
function concreteProvenance({ from, targetMember: destination, toEntry: selectedEntry, arrivals, established }: Candidate): JourneySourceReferences {
  return from.member || destination || arrivals || established !== undefined
    ? { concrete: JSON.stringify({ from, destination, selectedEntry, arrivals }) } : {};
}

function recordReplayedMove(
  state: Replayer,
  session: Session,
  resolved: ResolvedMove,
  baseProvenance: JourneySourceReferences,
  basis?: EligibilityBasis
): void {
  const { candidate, after } = resolved;
  if (resolved.entered.length) assertSessionAssignment(state, session, after, candidate.edge);
  const planned = instructionFor(state.model.graph, resolved);
  const instructionIndex = state.instructions.length;
  const references: JourneySourceReferences = Object.freeze({
    ...baseProvenance, ...(candidate.supported ? {} : { executionProblem: candidate.reason ?? "unsupported movement" }), ...guardProvenance(candidate, basis), ...state.stamp, proposal: state.proposal, occurrenceId: planned.occurrence
  });
  state.instructions.push({ ...planned, session: session.key, references: { ...references, ...concreteProvenance(candidate) }, ...opening(session, planned.entry) });
  session.emitted = true;
  const { entered, retained, removed, invocationReturn } = resolved;
  state.history.push({ session: sessionId(session.key), instruction: planned.instruction, occurrence: planned.occurrence, lifecycle: { entered, retained, removed, ...(invocationReturn ? { invocationReturn } : {}) } });
  session.pendingMoves.push(state.moves.length);
  state.moves.push({
    ref: `m${state.moves.length}`, proposalIndex: state.proposalIndex, proposal: state.proposal,
    sessionInstance: session.instance, session: session.key, edge: candidate.edge, source: candidate.source,
    sourceVertex: candidate.from.vertexOccurrence, entry: planned.entry, instructionIndex, references,
    ...(resolved.invocationReturn ? { invocationReturn: resolved.invocationReturn } : {})
  });
  queuePostMoveObservations(state, session, resolved);
  if (session.observedSinceMove.size) session.observed = resolved.before;
  session.observedSinceMove.clear();
  Object.assign(session, { configuration: after, provenance: baseProvenance });
}

function validateMemberMovement(state: Replayer, session: Session, { candidate, before, after }: ResolvedMove): void {
  if (session.scenario) {
    assertMemberProgress(state.model, state.kernel.representation.recognition, before, after, stepRequirements(state.model, session.scenario.step, state.scenario?.members));
    session.scenario.subjectOccurrence = subjectAfter(after, candidate, session.scenario.subjectOccurrence);
    session.scenario.experienced.add(session.scenario.subjectOccurrence);
  }
  if (!candidate.supported) state.executionProblems.push(session.scenario ? `Blocked at ${before.journeys.get(candidate.source)!.journey} (${candidate.source}): ${candidate.edge}: ${candidate.reason}` : candidate.reason ?? "unsupported movement");
}

function move(state: Replayer, step: Extract<ProposedStep, { move: unknown }>): void {
  const session = state.sessions.get(sessionId(step.session));
  if (!session) return reject(state, `moves in ${sessionId(step.session)}, which was never opened`);
  if (!state.scenario) assertExtensionProvenance(state, step.provenance);
  const before = session.configuration;
  const offered = state.kernel.candidates(before);
  // An untyped extension can leave out the stay a move is taken from; such a reference names no candidate.
  const key = step.move.from?.scope && candidateKey(step.move);
  const checked = assertStructuralPermission(state, session, step, offered.find((item) => candidateKey(item) === key));
  const scenarioMove = state.scenario ? prepareScenarioMove(state, session, step, before, checked.candidate) : undefined;
  if (checked.unsupportedReason !== undefined) {
    reject(state, `${step.move.edge} at ${step.move.source} is not a current supported candidate in ${sessionId(session.key)}`);
  }
  const candidate = checked.candidate;
  // A required exit continuation follows its exit with no stable configuration between them to observe.
  flush(state, session);
  if (!candidate.required) flushBeforeMove(state, session, candidate, before);
  if (scenarioMove) recordExclusions(state, session, before, scenarioMove.active, scenarioMove.classification.eligibility);
  const resolved = state.kernel.take(before, candidate);
  validateMemberMovement(state, session, resolved);
  for (const item of offered) state.discovered.add(item.edge);
  const scopePrefix = scenarioMove ? scenarioMove.active.step.step : state.proposal;
  state.scopeLeft.push(...scopeLeftBy(resolved, offered, scenarioMove?.classification).map((entry) => `${scopePrefix}: ${describeOmitted(entry)}`));
  const baseProvenance = scenarioMove ? scenarioMove.active.provenance : (step.provenance ?? {});
  recordReplayedMove(state, session, resolved, baseProvenance, scenarioMove?.basis);
}

/**
 * A frontier ends a proposal where concrete information is missing, and replay recomputes it from the session it
 * names: the information must be missing there, nothing else may be missing before it, and a movement that lacks
 * information must be one the session is permitted, and a Scenario Step eligible, to take. The proposal is then
 * unfinished: its observations, Steps and requirements wait for the resolution that continues it.
 */
function assertFrontier(state: Replayer, { session: key, ...claimed }: ConcreteFrontier): void {
  const session = state.sessions.get(sessionId(key));
  if (!session) return reject(state, `ends at a ${claimed.kind} frontier in ${sessionId(key)}, which was never opened`);
  const { configuration } = session;
  const requirements = session.scenario ? stepRequirements(state.model, session.scenario.step, state.scenario?.members) : claimed.kind === "selection" ? [] : [{ id: claimed.collection, collection: claimed.collection, locators: claimed.locators }];
  const first = frontierOf(state.model, state.kernel, configuration, requirements);
  if (claimed.kind === "arrival" || claimed.kind === "objective") {
    if (!sameFrontier(first, claimed)) reject(state, `ends at a ${claimed.kind} frontier of ${describeFrontier(claimed)}, but ${first ? `${first.kind} information of ${describeFrontier(first)} is missing first` : "nothing is missing"}`);
    ensureFrontierAnchor(state, session, claimed);
    return;
  }
  if (first) reject(state, `ends at a ${claimed.kind} frontier while ${first.kind} information of ${describeFrontier(first)} is missing first`);
  const candidate = state.kernel.permittedMoves(configuration).find((item) => sameFrontier(movementFrontier(state.model, requirements, item), claimed));
  if (!candidate) return reject(state, `ends at a ${claimed.kind} frontier, but no permitted movement of ${sessionId(key)} lacks that information`);
  if (session.scenario) eligibleMove(state, configuration, candidate, activeScenarioState(state, session, candidate.edge));
  ensureFrontierAnchor(state, session, claimed);
}

function finishProposal(state: Replayer): void {
  assertNoRequiredPending(state, "ends");
  if (state.completion === "reject-active-invocations") assertNoActiveInvocations(state, "ends");
  else recordActiveInvocations(state);
  if (state.scenario && state.nextStepIndex !== state.scenario.steps.length) {
    reject(state, `ends after ${state.nextStepIndex} of ${state.scenario.steps.length} expanded Scenario Steps`);
  }
  for (const session of state.sessions.values()) recordWitnesses(state, session);
  harvestActiveScenarioStep(state);
  for (const requirement of state.scenario?.members ?? []) if (!state.memberWitnesses.has(requirement.id)) reject(state, `unreachable fixture member requirement ${requirement.id}`);
  for (const session of state.sessions.values()) recordDiscovered(state, session.configuration);
  flush(state);
  for (const session of state.sessions.values()) recordUnobserved(state, session);
}

const leavesFor = (state: Replayer, session: Session, ids: ReadonlySet<OccurrenceId>): readonly JourneyOccurrence[] =>
  state.kernel.observableLeaves(session.configuration).filter((leaf) => ids.has(leaf.id));

function recordWitnesses(state: Replayer, session: Session): void {
  if (!session.scenario) return;
  const requirements = stepRequirements(state.model, session.scenario.step, state.scenario?.members);
  for (const id of witnessedRequirements(state.model, state.kernel.representation.recognition, session.configuration, requirements)) {
    session.scenario.witnessed.add(id);
    state.memberWitnesses.add(id);
  }
}

function queuePostMoveObservations(state: Replayer, session: Session, resolved: ResolvedMove): void {
  const leavesAfter = state.kernel.observableLeaves(resolved.after);
  const live = new Set(leavesAfter.map((leaf) => leaf.id));
  for (const id of [...session.pendingObservations]) if (!live.has(id)) session.pendingObservations.delete(id);
  const entered = leavesAfter.filter((leaf) => resolved.entered.includes(leaf.id));
  if (entered.length === 1) session.pendingObservations.add(entered[0]!.id);
  if (resolved.invocationReturn) {
    const resumed = leavesAfter.find((leaf) => leaf.vertexOccurrence === resolved.invocationReturn!.source);
    if (resumed) session.pendingObservations.add(resumed.id);
  }
}

function flushBeforeMove(state: Replayer, session: Session, candidate: Candidate, before: Configuration): void {
  const targets = new Set(session.pendingObservations);
  const sourceLeaf = state.kernel.observableLeaves(before).find((leaf) => leaf.id === candidate.source);
  if (sourceLeaf && !session.observedSinceMove.has(sourceLeaf.vertexOccurrence)) targets.add(sourceLeaf.id);
  if (targets.size) return observe(state, session, session.provenance, leavesFor(state, session, targets));
  recordWitnesses(state, session);
  settleInvocationReturns(state, session);
}

/** When a multi-child open immediately hits a frontier before emitting anything, anchor `stoppedAt` at the frontier's own stay. */
function ensureFrontierAnchor(state: Replayer, session: Session, claimed: Frontier): void {
  if (session.emitted) return;
  const matches = state.kernel.observableLeaves(session.configuration).filter((leaf) => {
    const scope = scopeOf(session.configuration, leaf);
    if (claimed.kind === "entering" || claimed.kind === "selection") {
      return leaf.vertex === claimed.source.vertex && leaf.member?.key === claimed.source.member && sameScope(scope, claimed.source.scope);
    }
    if (claimed.kind === "arrival") return leaf.entry === claimed.entry && leaf.vertex === claimed.vertex && sameScope(scope, claimed.scope);
    return collectionOf(state.model.graph, leaf.vertex)?.id === claimed.collection && sameScope(scope, claimed.scope);
  });
  if (matches.length === 1) observe(state, session, session.provenance, matches);
}

function recordActiveInvocations(state: Replayer): void {
  const entries = [...state.sessions.values()].flatMap((session) =>
    suspensionsOf(session.configuration).map((suspension) => `${sessionId(session.key)}: ${suspension.description}`)
  ).sort();
  state.activeInvocations.push(...entries);
}

function recordUnobserved(state: Replayer, session: Session): void {
  const leaves = state.kernel.observableLeaves(session.configuration)
    .filter((leaf) => !session.everObserved.has(leaf.vertexOccurrence))
    .sort((left, right) => journeyPath(session.configuration, left.id).localeCompare(journeyPath(session.configuration, right.id)));
  for (const leaf of leaves) {
    const dedup = `${session.instance}:${leaf.vertexOccurrence}`;
    if (state.seenUnobserved.has(dedup)) continue;
    state.seenUnobserved.add(dedup);
    state.unobserved.push(`${leaf.journey} at ${leaf.vertex} (${leaf.id}): active sibling not observed`);
  }
}

/** Pending required checkpoints (and semantic invocation-return survival) before another session acts or a proposal finishes. */
function flush(state: Replayer, except?: Session): void {
  for (const session of state.sessions.values()) {
    if (session === except) continue;
    if (session.pendingObservations.size) observe(state, session, session.provenance, leavesFor(state, session, session.pendingObservations));
    else settleInvocationReturns(state, session);
  }
}

function observe(state: Replayer, session: Session, provenance: JourneySourceReferences, leaves: readonly JourneyOccurrence[]): void {
  recordWitnesses(state, session);
  const point = checkpoint(session.configuration, state.checkpoints++, leaves, session.observed);
  for (const { occurrence, entry, journey: _journey, continuity, ...stay } of point.observations) {
    const instruction: Instruction = { kind: "state", ...stay };
    state.instructions.push({
      instruction, occurrence, entry, checkpoint: point.index, session: session.key,
      references: { ...provenance, ...state.stamp, proposal: state.proposal, occurrenceId: occurrence, checkpoint: String(point.index) }, ...opening(session, entry)
    });
    session.emitted = true;
    session.observedSinceMove.add(stay.vertexOccurrence);
    session.everObserved.add(stay.vertexOccurrence);
    state.history.push({ session: sessionId(session.key), instruction, occurrence, observed: { checkpoint: point.index, continuity } });
  }
  session.pendingObservations.clear();
  if (point.observations.length) {
    settlePendingMoves(state, session, state.instructions.length - 1);
    session.pendingMoves.length = 0;
  }
  state.unverified.push(...unverifiedRetention(point));
}

/** Establish from Graph lifecycle whether each pending invocation return's resumed stay survived at a stable observable configuration. */
function settleInvocationReturns(state: Replayer, session: Session): void {
  if (!session.pendingMoves.length || !state.kernel.observableLeaves(session.configuration).length) return;
  const stays = new Set([...session.configuration.journeys.values()].map((item) => item.vertexOccurrence));
  for (const move of session.pendingMoves.map((index) => state.moves[index]!)) {
    if (move.invocationReturn && move.invocationReturn.sourceCurrent === undefined) {
      move.invocationReturn = { ...move.invocationReturn, sourceCurrent: stays.has(move.invocationReturn.source) };
    }
  }
}

/** What the state checkpoint ending at `atInstruction` anchors for the movements since the previous checkpoint. */
function settlePendingMoves(state: Replayer, session: Session, atInstruction: number): void {
  for (const move of session.pendingMoves.map((index) => state.moves[index]!)) move.atInstruction = atInstruction;
  settleInvocationReturns(state, session);
}

/** The session's first operation after an independent arrival opens its frame entry; every other one opens nothing. */
function opening(session: Session, entry: Id): Pick<ReplayedInstruction, "opensEntry" | "entryOpening"> {
  const pending = session.opening;
  session.opening = undefined;
  if (pending?.entry === undefined) return { opensEntry: false };
  return { opensEntry: true, ...(pending.entry === entry ? {} : { entryOpening: pending.entry }) };
}

const hasBinding = (model: UjgModel, entry: Id) => entryBindingsOf(model.entryBinding, entry).length > 0;

/**
 * The entry an independent arrival opens: the outermost bound entry, descending only through CompositeStates with a
 * single child. Several children with bound entries and no bound frame name no opening: that is unsupported, never a
 * choice by order. Without any binding, nothing opens and the initial state is a declared precondition of the run.
 */
function frameOpening(model: UjgModel, configuration: Configuration): Id | undefined {
  const root = [...configuration.journeys.values()].find((item) => item.parentScope === undefined);
  if (root) return openingFrom(model, configuration, root.id);
  return openingIn(model, configuration, [...configuration.composites.values()].find((item) => item.parentJourney === undefined)!);
}

function openingFrom(model: UjgModel, configuration: Configuration, id: string): Id | undefined {
  const occurrence = journeyOccurrence(configuration, id);
  if (hasBinding(model, occurrence.entry)) return occurrence.entry;
  const composite = configuration.composites.get(occurrence.vertexOccurrence);
  return composite ? openingIn(model, configuration, composite) : undefined;
}

function openingIn(model: UjgModel, configuration: Configuration, composite: CompositeOccurrence): Id | undefined {
  if (composite.children.length === 1) return openingFrom(model, configuration, composite.children[0]);
  const bound = nestedIn(configuration, composite.id).journeys.map((id) => journeyOccurrence(configuration, id).entry).filter((entry) => hasBinding(model, entry));
  if (bound.length) unsupported(`${composite.composite} has several children with EntryBindings (${[...new Set(bound)].join(", ")}) and no bound frame entry; the entry to open must be explicit`);
  return undefined;
}
