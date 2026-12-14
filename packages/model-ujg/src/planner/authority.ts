// Scenario Step authority shared by the built-in Scenario resolver and Scenario replay: what the compiler
// builds, the provenance a Step owns, where a Step subject is current, and which candidates a Step's Conditions are
// judged over. It resolves nothing: the resolver proposes with it and replay verifies independently with it.
// Internal to journey-model-ujg; never exposed through extension or KernelView contracts.
import { unsupported } from "../errors.js";
import type { UjgModel } from "../model/model.js";
import type { Id } from "../modules/core.js";
import { expandScenario, selectScenario, type ExperienceStep } from "../model/scenario.js";
import type { Candidate } from "../semantics/candidates.js";
import { compositeOccurrences, withinScope, type Configuration, type OccurrenceId } from "../semantics/configuration.js";
import { normalizeConditionAssumptions, type ConditionAssumptions, type NormalizedConditionAssumptions } from "./conditions.js";

/** The selected Scenario, its expanded Steps and its premises, built by the compiler; never derived from proposal names. */
export type ScenarioAuthority = Readonly<{
  scenario: Id;
  steps: readonly ExperienceStep[];
  assumptions?: NormalizedConditionAssumptions;
}>;

/** Build deeply immutable Scenario authority from the selected Scenario and optional boolean premises. */
export function scenarioAuthority(model: UjgModel, selection?: string, conditionAssumptions?: ConditionAssumptions): ScenarioAuthority {
  const scenario = selectScenario(model, selection);
  const steps = expandScenario(model, scenario);
  refuseObservableConditions(model, steps);
  const assumptions = conditionAssumptions === undefined ? undefined : normalizeConditionAssumptions(model, steps, conditionAssumptions);
  return Object.freeze({ scenario, steps, ...(assumptions ? { assumptions } : {}) });
}

/** Planning does not yet tell members of a StateCollection apart, so a Step that names one by its locators is refused. */
function refuseObservableConditions(model: UjgModel, steps: readonly ExperienceStep[]): void {
  for (const { step, effectiveConditions } of steps) {
    const observable = effectiveConditions.find((id) => model.observability.observableConditions.has(id));
    if (observable !== undefined) unsupported(`${step}: ObservableCondition ${observable} is not supported by this binding`);
  }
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
  permitted.filter((candidate) => candidate.required || withinScope(configuration, candidate.source, subject));
