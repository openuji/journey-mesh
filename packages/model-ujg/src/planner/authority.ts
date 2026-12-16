// Scenario Step authority shared by the built-in Scenario resolver and Scenario replay: what the compiler
// builds, the provenance a Step owns, where a Step subject is current, and which candidates a Step's Conditions are
// judged over. It resolves nothing: the resolver proposes with it and replay verifies independently with it.
// Internal to journey-model-ujg; never exposed through extension or KernelView contracts.
import { compositeOccurrences, withinScope, type Configuration, type JourneyOccurrence, type OccurrenceId } from "../graph/configuration.js";
import type { UjgModel } from "../model/model.js";
import { diagnosticsAffecting, evaluateEligibility, type ConditionContext } from "../modules/condition.js";
import type { Id } from "../modules/core.js";
import type { Recognition } from "../modules/observability.js";
import { expandScenario, selectScenario, type ExperienceStep } from "../modules/scenario.js";
import { normalizeConditionAssumptions, type ConditionAssumptions, type NormalizedConditionAssumptions } from "./conditions.js";
import type { MemberRequirement } from "./members.js";
import type { Candidate } from "./kernel.js";
import { recognizedContext } from "./recognition.js";

/** The selected Scenario, its expanded Steps and its premises, built by the compiler; never derived from proposal names. */
export type ScenarioAuthority = Readonly<{
  scenario: Id;
  steps: readonly ExperienceStep[];
  assumptions?: NormalizedConditionAssumptions;
  members?: readonly MemberRequirement[];
  /** The members that the selection names explicitly: they ask to be recognized, and require nothing of a Step. */
  selected?: readonly MemberRequirement[];
}>;

/** Build deeply immutable Scenario authority from the selected Scenario and optional boolean premises. */
export function scenarioAuthority(model: UjgModel, selection?: string, conditionAssumptions?: ConditionAssumptions, members: readonly MemberRequirement[] = [], selected: readonly MemberRequirement[] = []): ScenarioAuthority {
  const scenario = selectScenario(model, selection);
  const steps = expandScenario(model.scenario, scenario);
  const assumptions = conditionAssumptions === undefined ? undefined : normalizeConditionAssumptions(model, steps, conditionAssumptions);
  return Object.freeze({ scenario, steps, members, selected, ...(assumptions ? { assumptions } : {}) });
}

/**
 * The provenance of one expanded Step. `phaseId` repeats `scenarioId` for consumers that still read it.
 * Known limitation: excluding a Scenario by `phaseId` excludes only the Steps it directly contains, not Steps of
 * Scenarios it references.
 */
export type ScenarioProvenance = Readonly<{
  scenarioId: Id;
  phaseId: Id;
  scenarioPath: readonly Id[];
  stepId: Id;
  effectiveConditions: readonly Id[];
}>;

/** What a Step asks of the StateCollections it meets: the members of its fixture, and those its intended ObservableConditions describe. */
export const stepRequirements = (model: UjgModel, step: ExperienceStep, fixtures: readonly MemberRequirement[] = []): readonly MemberRequirement[] =>
  [...fixtures, ...step.effectiveConditions.flatMap((id) => model.observability.observableConditions.get(id) ?? [])];

/** The keys Scenario authority owns; forbidden on the proposals of every other resolver. */
export const scenarioProvenanceKeys = {
  scenarioId: true, phaseId: true, scenarioPath: true, stepId: true, effectiveConditions: true
} as const satisfies Record<keyof ScenarioProvenance, true>;

export const stepProvenance = (step: ExperienceStep): ScenarioProvenance => ({
  scenarioId: step.scenario, phaseId: step.scenario, scenarioPath: step.scenarioPath, stepId: step.step, effectiveConditions: step.effectiveConditions
});

export type SubjectOccurrence<S> = Readonly<{ session: S; occurrence: OccurrenceId }>;

/** Where a Step subject is current across sessions, and which of those occurrences no earlier Step experienced. */
export function subjectArrivals<S extends Readonly<{ configuration: Configuration }>>(
  sessions: Iterable<S>,
  subject: Id,
  experiencedIn: (session: S) => ReadonlySet<OccurrenceId> | undefined
): Readonly<{ current: readonly SubjectOccurrence<S>[]; fresh: readonly SubjectOccurrence<S>[] }> {
  const current = [...sessions].flatMap((session) => compositeOccurrences(session.configuration, subject).map((item) => ({ session, occurrence: item.id })));
  return { current, fresh: current.filter((item) => !experiencedIn(item.session)?.has(item.occurrence)) };
}

/**
 * The permitted candidates a Step's Conditions are judged over: the pending required continuations, which are then all
 * the kernel permits and all at one source, otherwise the permitted work within the Step subject.
 */
export const stepCandidates = (configuration: Configuration, permitted: readonly Candidate[], subject: OccurrenceId): readonly Candidate[] =>
  permitted.filter((candidate) => candidate.required || withinSubject(configuration, candidate, subject));

/** A vertex is the member State of one StateCollection at most: entering a member at the same vertex stays in the collection. */
export const changesSubjectMember = ({ from, target, targetMember }: Candidate, subject: OccurrenceId) =>
  from.vertexOccurrence === subject && targetMember !== undefined && target === from.vertex;

export const withinSubject = (configuration: Configuration, candidate: Candidate, subject: OccurrenceId): boolean =>
  withinScope(configuration, candidate.source, subject) || changesSubjectMember(candidate, subject);

/** Whether a stay is the Step's subject or lies within it. */
export const inSubject = (configuration: Configuration, stay: JourneyOccurrence, subject: OccurrenceId): boolean =>
  withinScope(configuration, stay.id, subject) || stay.vertexOccurrence === subject;

/** Member traversal retains the authored Step subject while entering its next concrete occurrence. */
export const subjectAfter = (configuration: Configuration, candidate: Candidate, subject: OccurrenceId): OccurrenceId =>
  changesSubjectMember(candidate, subject) ? configuration.journeys.get(candidate.source)!.vertexOccurrence : subject;

/** A session's Step as the verifier holds it, which a selector may only read. */
export type StepView = Readonly<{ step: ExperienceStep; subjectOccurrence: OccurrenceId; context: ConditionContext; experienced: ReadonlySet<OccurrenceId> }>;

/** The verifier's Scenario progress, which is the only record of it, as projected for a selector. */
export type ScenarioProjection = Readonly<{ steps: readonly ExperienceStep[]; nextStepIndex: number; sessions: ReadonlyMap<string, StepView> }>;

/** The session in the Step entered last, if any. */
export const currentStepSession = <S extends Readonly<{ step: ExperienceStep }>>(steps: readonly ExperienceStep[], nextStepIndex: number, sessions: ReadonlyMap<string, S>) =>
  [...sessions].find(([, item]) => item.step === steps[nextStepIndex - 1]);

/** What a Step's Conditions and the recognition evidence make of `candidates`, with the conflicts that bear on taking one of `chosen`. */
export function stepEligibility(model: UjgModel, recognition: Recognition, configuration: Configuration, candidates: readonly Candidate[], context: ConditionContext, chosen = candidates) {
  const eligibility = evaluateEligibility(candidates, recognizedContext(model, recognition, configuration, candidates, context));
  return { eligibility, conflicts: diagnosticsAffecting(eligibility, candidates, chosen) };
}
