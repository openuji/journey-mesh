// Pure Scenario selection and expansion: the ordered experiences a Scenario declares, each with the Conditions it is
// intended under. Needs no actors, entries, bindings or kernel, and selects no transitions.
import { invalid, snapshot, unsupported } from "../errors.js";
import type { UjgModel } from "./model.js";
import type { Id } from "../modules/core.js";

/** Deeply immutable expanded Step shared across Scenario expansion, resolution and replay authority. */
export type ExperienceStep = Readonly<{
  /** The selected Scenario's Steps that led here, outermost first, ending with `step`. */
  scenarioPath: readonly Id[];
  step: Id;
  /** The Scenario that contains `step`. */
  scenario: Id;
  /** The CompositeState to experience. */
  subject: Id;
  /** Sorted union of the Conditions of `step` and of every Scenario-reference Step on `scenarioPath`. */
  effectiveConditions: readonly Id[];
}>;

const compareCodeUnit = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

/** The selected Scenario, or the only root Scenario (one no Step uses as its subject). */
export function selectScenario(model: UjgModel, selection: string | undefined): Id {
  if (selection !== undefined) {
    if (model.graph.journeys.has(selection)) unsupported(`select a Scenario; ${selection} is a Journey`);
    if (!model.scenario.scenarios.has(selection)) unsupported(`select a Scenario; ${selection} is not a Scenario`);
    return selection;
  }
  const referenced = new Set([...model.scenario.steps.values()].filter((step) => step.subjectKind === "scenario").map((step) => step.subject));
  const roots = [...model.scenario.scenarios.keys()].filter((id) => !referenced.has(id));
  if (roots.length > 1) unsupported("select a Scenario; root Scenarios have no defined order");
  if (!roots.length) unsupported("document declares no Scenario");
  return roots[0]!;
}

/**
 * Expands a Scenario in `previous` order into deeply immutable Steps. A Step whose subject is a Scenario is replaced
 * by that Scenario's whole sequence, each time it is used. Conditions accumulate only along the expansion path: never
 * along `previous`.
 */
export function expandScenario(model: UjgModel, scenarioId: Id): readonly ExperienceStep[] {
  return snapshot(expand(model, scenarioId, [], new Set()));
}

function expand(model: UjgModel, scenarioId: Id, path: readonly Id[], inherited: ReadonlySet<Id>): ExperienceStep[] {
  const scenario = model.scenario.scenarios.get(scenarioId);
  if (!scenario) invalid(`Expected ${scenarioId} to be Scenario`);
  return scenario.steps.flatMap((stepId) => {
    const step = model.scenario.steps.get(stepId)!;
    const scenarioPath = [...path, stepId];
    const effectiveConditions = new Set([...inherited, ...step.conditions]);
    if (step.subjectKind === "scenario") return expand(model, step.subject, scenarioPath, effectiveConditions);
    return [{ scenarioPath, step: stepId, scenario: scenarioId, subject: step.subject, effectiveConditions: [...effectiveConditions].sort(compareCodeUnit) }];
  });
}
