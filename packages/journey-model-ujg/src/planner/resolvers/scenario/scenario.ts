// Scenario expansion: the ordered experiences a Scenario declares, each with the Conditions it is intended under.
// It needs no actors, entries or bindings, and it selects no transitions.
import { invalid } from "../../../document.js";
import type { Id, UjgModel } from "../../../model/model.js";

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

/**
 * Expands a Scenario in `previous` order. A Step whose subject is a Scenario is replaced by that Scenario's whole
 * sequence, each time it is used. Conditions accumulate only along the expansion path: never along `previous`.
 */
export function expandScenario(model: UjgModel, scenarioId: Id): readonly ExperienceStep[] {
  return expand(model, scenarioId, [], new Set());
}

function expand(model: UjgModel, scenarioId: Id, path: readonly Id[], inherited: ReadonlySet<Id>): ExperienceStep[] {
  const scenario = model.scenarios.get(scenarioId);
  if (!scenario) invalid(`Expected ${scenarioId} to be Scenario`);
  return scenario.steps.flatMap((stepId) => {
    const step = model.steps.get(stepId)!;
    const scenarioPath = [...path, stepId];
    const effectiveConditions = new Set([...inherited, ...step.conditions]);
    if (step.subjectKind === "scenario") return expand(model, step.subject, scenarioPath, effectiveConditions);
    return [Object.freeze({ scenarioPath, step: stepId, scenario: scenarioId, subject: step.subject, effectiveConditions })];
  });
}
