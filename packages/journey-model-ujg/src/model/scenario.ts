// Pure Scenario selection and expansion: the ordered experiences a Scenario declares, each with the Conditions it is
// intended under. Needs no actors, entries, bindings or kernel, and selects no transitions.
import { invalid, snapshot, unsupported } from "../document.js";
import type { Id, UjgModel } from "./model.js";

export type ExperienceStep = Readonly<{
  /** The selected Scenario's Steps that led here, outermost first, ending with `step`. */
  scenarioPath: readonly Id[];
  step: Id;
  /** The Scenario that contains `step`. */
  scenario: Id;
  /** The CompositeState to experience. */
  subject: Id;
  /** Union of the Conditions of `step` and of every Scenario-reference Step on `scenarioPath`. */
  effectiveConditions: ReadonlySet<Id>;
}>;

/** Deeply immutable expanded Step shared between Scenario resolution and Scenario replay authority. */
export type ScenarioStep = Readonly<{
  scenarioPath: readonly Id[];
  step: Id;
  scenario: Id;
  subject: Id;
  effectiveConditions: readonly Id[];
}>;

const compareCodeUnit = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

/** D1 and D2: a selected Scenario, or the only root Scenario (one no Step uses as its subject). */
export function selectScenario(model: UjgModel, selection: string | undefined): Id {
  if (selection !== undefined) {
    if (model.journeys.has(selection)) unsupported(`select a Scenario; ${selection} is a Journey`);
    if (!model.scenarios.has(selection)) unsupported(`select a Scenario; ${selection} is not a Scenario`);
    return selection;
  }
  const referenced = new Set([...model.steps.values()].filter((step) => step.subjectKind === "scenario").map((step) => step.subject));
  const roots = [...model.scenarios.keys()].filter((id) => !referenced.has(id));
  if (roots.length > 1) unsupported("select a Scenario; root Scenarios have no defined order");
  if (!roots.length) unsupported("document declares no Scenario");
  return roots[0]!;
}

/**
 * Expands a Scenario in `previous` order. A Step whose subject is a Scenario is replaced by that Scenario's whole
 * sequence, each time it is used. Conditions accumulate only along the expansion path: never along `previous`.
 */
export function expandScenario(model: UjgModel, scenarioId: Id): readonly ExperienceStep[] {
  return Object.freeze(expand(model, scenarioId, [], new Set()));
}

/** Deeply frozen authoritative expanded Steps derived from `expandScenario`. */
export function expandScenarioSteps(model: UjgModel, scenarioId: Id): readonly ScenarioStep[] {
  return snapshot(expandScenario(model, scenarioId).map((item) => ({
    scenarioPath: item.scenarioPath,
    step: item.step,
    scenario: item.scenario,
    subject: item.subject,
    effectiveConditions: [...item.effectiveConditions].sort(compareCodeUnit)
  })));
}

function expand(model: UjgModel, scenarioId: Id, path: readonly Id[], inherited: ReadonlySet<Id>): ExperienceStep[] {
  const scenario = model.scenarios.get(scenarioId);
  if (!scenario) invalid(`Expected ${scenarioId} to be Scenario`);
  return scenario.steps.flatMap((stepId) => {
    const step = model.steps.get(stepId)!;
    const scenarioPath = Object.freeze([...path, stepId]);
    const effectiveConditions = new Set([...inherited, ...step.conditions]);
    if (step.subjectKind === "scenario") return expand(model, step.subject, scenarioPath, effectiveConditions);
    return [Object.freeze({ scenarioPath, step: stepId, scenario: scenarioId, subject: step.subject, effectiveConditions })];
  });
}
