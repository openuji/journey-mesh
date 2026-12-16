// Scenario authority as the verifier enforces it, independently of whoever proposed the steps: Step order, subject
// scope, Condition eligibility, member progress and witnessing. Only a realization with bound authority reaches these.
import type { JourneySourceReferences } from "@journey-mesh/execution-model";

import { unsupported } from "../errors.js";
import { candidateKey } from "../graph/candidates.js";
import { compositeOccurrences, withinScope, type Configuration, type OccurrenceId } from "../graph/configuration.js";
import { eligibilityOf, type EligibilityBasis, type EligibilityResult } from "../modules/condition.js";
import type { Id } from "../modules/core.js";
import type { ExperienceStep } from "../modules/scenario.js";
import { currentStepSession, stepCandidates, stepEligibility, stepProvenance, stepRequirements, subjectAfter, subjectArrivals, withinSubject } from "./authority.js";
import { conditionContextFor, formatPremises } from "./conditions.js";
import { describeConditionExcluded, type ScopeClassification } from "./evidence.js";
import type { Candidate } from "./kernel.js";
import { assertMemberProgress, currentRequirements, qualificationKey, witnessedRequirements, type MemberRequirement } from "./members.js";
import { assertNoDerivedKeys, configurationOf, emissionOf, reject, type Realization, type ScenarioProgress, type SessionStep } from "./realization.js";
import { sessionId, type PathProposal, type ProposedStep } from "./resolver.js";
import type { ResolvedMove } from "./walk.js";

/** Only reached where `scenario` is bound. */
const progressOf = (run: Realization): ScenarioProgress => run.scenario!;

export function assertScenarioProposalShape(run: Realization, proposals: readonly PathProposal[]): void {
  const { scenario } = progressOf(run).authority;
  if (proposals.length !== 1) unsupported(`Resolver ${run.resolver}: Scenario replay expects 1 proposal, got ${proposals.length}`);
  if (proposals[0]!.name !== scenario) unsupported(`Resolver ${run.resolver} proposal ${proposals[0]!.name}: proposal name does not match selected Scenario ${scenario}`);
}

const sameStringList = (actual: unknown, expected: readonly string[]) =>
  Array.isArray(actual) && actual.length === expected.length && actual.every((item, index) => item === expected[index]);

const sameProvenanceValue = (actual: unknown, expected: string | readonly string[]) =>
  typeof expected === "string" ? actual === expected : sameStringList(actual, expected);

function assertScenarioArrivalProvenance(run: Realization, provenance: JourneySourceReferences | undefined, expected: ExperienceStep): void {
  assertNoDerivedKeys(run, provenance);
  if (!provenance) reject(run, `missing Scenario provenance for ${expected.scenarioPath.join(" > ")}`);
  for (const [key, value] of Object.entries(stepProvenance(expected))) {
    if (!Object.hasOwn(provenance!, key) || !sameProvenanceValue(provenance![key], value)) {
      reject(run, `Scenario provenance ${key} does not match expected Step ${expected.scenarioPath.join(" > ")}`);
    }
  }
}

export function assertScenarioMoveProvenance(run: Realization, provenance: JourneySourceReferences | undefined, active: ExperienceStep): void {
  assertNoDerivedKeys(run, provenance);
  for (const [key, value] of Object.entries(stepProvenance(active))) {
    if (provenance && Object.hasOwn(provenance, key) && !sameProvenanceValue(provenance[key], value)) {
      reject(run, `move cannot change Scenario Step authority (${key} does not match ${active.scenarioPath.join(" > ")})`);
    }
  }
}

/** The Condition context and authoritative provenance the verifier binds for an expanded Step, from its own authority. */
function stepBinding(run: Realization, step: ExperienceStep): Pick<SessionStep, "context" | "provenance"> {
  const context = conditionContextFor(step, progressOf(run).authority.assumptions);
  const premises = formatPremises(context.assumptions);
  return { context, provenance: Object.freeze({ ...stepProvenance(step), ...(premises.length ? { conditionPremises: premises } : {}) }) };
}

function nextExpectedStep(run: Realization, action: string): ExperienceStep {
  const progress = progressOf(run);
  const expected = progress.authority.steps[progress.nextStepIndex];
  if (!expected) reject(run, `${action} after all expanded Scenario Steps were already visited`);
  return expected!;
}

function recordExclusions(run: Realization, id: string, configuration: Configuration, active: SessionStep, eligibility: EligibilityResult): void {
  const where = active.step.scenarioPath.join(" > ");
  for (const entry of eligibility.excluded) {
    const dedup = JSON.stringify([run.trace.proposalIndex, emissionOf(run, id).instance, candidateKey(entry.candidate), active.step.scenarioPath]);
    if (run.trace.seenExclusions.has(dedup)) continue;
    run.trace.seenExclusions.add(dedup);
    run.trace.conditionExcluded.push(describeConditionExcluded(where, configuration, entry));
  }
}

function harvestScopedExclusions(run: Realization, id: string, active: SessionStep, excludeScope?: OccurrenceId): void {
  const configuration = configurationOf(run, id);
  const scoped = stepCandidates(configuration, run.kernel.permittedMoves(configuration), active.subjectOccurrence)
    .filter((item) => excludeScope === undefined || !withinScope(configuration, item.source, excludeScope));
  if (!scoped.length) return;
  const { eligibility } = stepEligibility(run.model, run.kernel.representation.recognition, configuration, scoped, active.context);
  if (eligibility.diagnostics.length) reject(run, eligibility.diagnostics[0]!.message);
  recordExclusions(run, id, configuration, active, eligibility);
}

/** Validate conflicts and capture quiescent exclusions of the Step that is ending before advancing to the next Step. */
export function harvestActiveStep(run: Realization, excludeId?: string, excludeScope?: OccurrenceId): void {
  const progress = progressOf(run);
  const found = currentStepSession(progress.authority.steps, progress.nextStepIndex, progress.sessions);
  if (!found) return;
  const [id, active] = found;
  for (const condition of active.step.effectiveConditions) {
    if (run.model.observability.observableConditions.has(condition) && !active.witnessed.has(condition)) reject(run, `unresolved ObservableCondition ${condition}: no qualifying member was established`);
  }
  harvestScopedExclusions(run, id, active, id === excludeId ? excludeScope : undefined);
}

/** What an independent arrival binds: the next expected Step, not yet in a session that is open already. */
export function assertScenarioOpenAllowed(run: Realization, step: Extract<ProposedStep, { open: unknown }>): ExperienceStep {
  const expected = nextExpectedStep(run, `opens ${step.open.entry}`);
  assertScenarioArrivalProvenance(run, step.provenance, expected);
  if (run.sessions.has(sessionId(step.open.session))) {
    reject(run, `opens ${step.open.entry} for ${sessionId(step.open.session)}, which is already open; Scenario arrival cannot reopen a session`);
  }
  return expected;
}

export function bindScenarioOpen(run: Realization, expected: ExperienceStep, entry: Id, configuration: Configuration): SessionStep {
  const matches = compositeOccurrences(configuration, expected.subject);
  if (matches.length !== 1) reject(run, `opens ${entry}, making ${expected.subject} current ${matches.length} times`);
  const subjectOccurrence = matches[0]!.id;
  return { step: expected, subjectOccurrence, ...stepBinding(run, expected), experienced: new Set([subjectOccurrence]), witnessed: new Set() };
}

/** Makes `bound` the session's Step; the next expected Step follows it. */
export function enterScenarioStep(run: Realization, id: string, bound: SessionStep): void {
  const progress = progressOf(run);
  progress.sessions.set(id, bound);
  progress.nextStepIndex++;
}

function resolveFreshSubject(run: Realization, id: string, expected: ExperienceStep): OccurrenceId {
  const sessions = [...run.sessions].map(([sessionKey, { configuration }]) => ({ id: sessionKey, configuration }));
  const { current, fresh } = subjectArrivals(sessions, expected.subject, (session) => progressOf(run).sessions.get(session.id)?.experienced);
  if (fresh.length > 1) reject(run, `arrives at ${expected.subject}, which is current in several places`);
  if (!fresh.length) {
    if (current.length) reject(run, `arrives at ${expected.subject}, a retained occurrence already experienced (${current[0]!.occurrence})`);
    reject(run, `arrives at ${expected.subject}, which is not current in ${id}`);
  }
  if (fresh[0]!.session.id !== id) reject(run, `arrives at ${expected.subject} in ${id}, but its fresh occurrence is in ${fresh[0]!.session.id}`);
  return fresh[0]!.occurrence;
}

export function bindScenarioArrival(run: Realization, id: string, step: Extract<ProposedStep, { arrive: unknown }>): SessionStep {
  const expected = nextExpectedStep(run, `arrives at ${step.arrive.subject}`);
  if (step.arrive.subject !== expected.subject) reject(run, `arrives at ${step.arrive.subject}, expected ${expected.subject}`);
  assertScenarioArrivalProvenance(run, step.provenance, expected);
  const subjectOccurrence = resolveFreshSubject(run, id, expected);
  const experienced = progressOf(run).sessions.get(id)?.experienced ?? new Set<OccurrenceId>();
  return { step: expected, subjectOccurrence, ...stepBinding(run, expected), experienced, witnessed: new Set() };
}

export function commitScenarioArrival(run: Realization, id: string, next: SessionStep): void {
  harvestActiveStep(run, id, next.subjectOccurrence);
  next.experienced.add(next.subjectOccurrence);
  enterScenarioStep(run, id, next);
}

/** The session's Step, where it is the current one. */
export function activeStep(run: Realization, id: string, edge: Id): SessionStep {
  const progress = progressOf(run);
  const expected = progress.authority.steps[progress.nextStepIndex - 1];
  const active = progress.sessions.get(id);
  if (!active || !expected || active.step !== expected) reject(run, `moves ${edge} under an inactive Scenario Step`);
  return active!;
}

function moveBasis(run: Realization, eligibility: EligibilityResult, candidate: Candidate): EligibilityBasis {
  const classified = eligibilityOf(eligibility, candidate);
  if (classified?.status === "eligible") return classified.basis;
  if (classified?.status === "excluded") reject(run, `${candidate.edge} is excluded under Scenario Conditions (${classified.reason})`);
  if (classified?.status === "unresolved") reject(run, `${candidate.edge} has an unresolved guard (${classified.reason})`);
  return reject(run, `${candidate.edge} is not eligible under Scenario Conditions`);
}

export type ScenarioMove = Readonly<{ active: SessionStep; basis: EligibilityBasis; classification: ScopeClassification }>;

/** Whether the Step's subject holds the candidate, and the Conditions of its circumstances make it eligible. */
export function eligibleMove(run: Realization, before: Configuration, candidate: Candidate, active: SessionStep): ScenarioMove {
  if (!candidate.required && !withinSubject(before, candidate, active.subjectOccurrence)) {
    reject(run, `${candidate.edge} at ${candidate.source} is outside the active Scenario subject ${active.step.subject} (${active.subjectOccurrence})`);
  }
  const permitted = run.kernel.permittedMoves(before);
  const offered = stepCandidates(before, permitted, active.subjectOccurrence);
  // A conflict among transitions that are no alternative of this one is judged where the Step stops.
  const { eligibility, conflicts: [conflict] } = stepEligibility(run.model, run.kernel.representation.recognition, before, offered, active.context, [candidate]);
  if (conflict) reject(run, conflict.message);
  const basis = moveBasis(run, eligibility, candidate);
  return { active, basis, classification: { permittedKeys: new Set(permitted.map(candidateKey)), eligibility } };
}

export function prepareScenarioMove(run: Realization, id: string, step: Extract<ProposedStep, { move: unknown }>, before: Configuration, candidate: Candidate): ScenarioMove {
  const active = activeStep(run, id, step.move.edge);
  assertScenarioMoveProvenance(run, step.provenance, active.step);
  return eligibleMove(run, before, candidate, active);
}

export function recordScenarioExclusions(run: Realization, id: string, before: Configuration, move: ScenarioMove): void {
  recordExclusions(run, id, before, move.active, move.classification.eligibility);
}

/** The Step's subject follows the movement, and the member it asks for has to be on the way. */
export function advanceSubject(run: Realization, id: string, { candidate, before, after }: ResolvedMove): void {
  const active = progressOf(run).sessions.get(id)!;
  const { members } = progressOf(run).authority;
  assertMemberProgress(run.model, run.kernel.representation.recognition, before, after, stepRequirements(run.model, active.step, members), run.sessions.get(id)!.qualified);
  active.subjectOccurrence = subjectAfter(after, candidate, active.subjectOccurrence);
  active.experienced.add(active.subjectOccurrence);
}

/** What a session's Step asks of its collections, its fixture members included. */
export function sessionRequirements(run: Realization, id: string): readonly MemberRequirement[] {
  const active = run.scenario?.sessions.get(id);
  return active ? stepRequirements(run.model, active.step, progressOf(run).authority.members) : [];
}

/** What a session's Step asks of its collections, with the members the selection names: what may be asked of a page. */
export const requestRequirements = (run: Realization, id: string): readonly MemberRequirement[] =>
  run.scenario?.sessions.has(id) ? [...sessionRequirements(run, id), ...run.scenario.authority.selected ?? []] : [];

/** Keeps what the stays meet now as history of each stay, and witnesses the requirements that are met in order. */
export function recordWitnesses(run: Realization, id: string): void {
  const active = run.scenario?.sessions.get(id);
  if (!active) return;
  const progress = progressOf(run);
  const requirements = stepRequirements(run.model, active.step, progress.authority.members);
  const { configuration, qualified } = run.sessions.get(id)!;
  const { recognition } = run.kernel.representation;
  // Each on its own: what one member meets says nothing against what another selection asks of another.
  for (const requirement of requestRequirements(run, id)) {
    for (const { source, satisfied } of currentRequirements(run.model, recognition, configuration, [requirement], qualified)) {
      if (satisfied) qualified.add(qualificationKey(source, requirement));
    }
  }
  for (const witnessed of witnessedRequirements(run.model, recognition, configuration, requirements, qualified)) {
    active.witnessed.add(witnessed);
    progress.memberWitnesses.add(witnessed);
  }
}

export function assertStepsExhausted(run: Realization): void {
  const { nextStepIndex, authority } = progressOf(run);
  if (nextStepIndex !== authority.steps.length) reject(run, `ends after ${nextStepIndex} of ${authority.steps.length} expanded Scenario Steps`);
}

/** What the end of the Scenario still has to witness: each session's current Step, then every fixture member. */
export function assertScenarioWitnessed(run: Realization): void {
  const progress = progressOf(run);
  for (const id of run.sessions.keys()) recordWitnesses(run, id);
  harvestActiveStep(run);
  for (const requirement of progress.authority.members ?? []) if (!progress.memberWitnesses.has(requirement.id)) reject(run, `unreachable fixture member requirement ${requirement.id}`);
}
