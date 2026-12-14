// The Scenario domain: ordered experiences of CompositeStates, and the Conditions they are intended under.
import { snapshot, unsupported } from "../errors.js";
import type { GraphModel } from "../graph/model.js";
import { required, type Id, type Ids, type Labeled, type Table } from "./core.js";

/** A Scenario with its Steps in `previous` order. */
export type ModelScenario = Labeled & Readonly<{ steps: Ids }>;
export type ModelStep = Labeled & Readonly<{ scenario: Id; subject: Id; subjectKind: "composite" | "scenario"; conditions: Ids }>;

export type ScenarioModel = Readonly<{
  scenarios: Table<ModelScenario>;
  steps: Table<ModelStep>;
}>;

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

/** The Scenarios that no Step uses as its subject. */
export function rootScenarios({ scenarios, steps }: ScenarioModel): Ids {
  const referenced = new Set([...steps.values()].filter((step) => step.subjectKind === "scenario").map((step) => step.subject));
  return [...scenarios.keys()].filter((id) => !referenced.has(id));
}

/** The selected Scenario, or the only root Scenario. */
export function selectScenario({ graph, scenario }: Readonly<{ graph: GraphModel; scenario: ScenarioModel }>, selection: string | undefined): Id {
  if (selection !== undefined) {
    if (graph.journeys.has(selection)) unsupported(`select a Scenario; ${selection} is a Journey`);
    if (!scenario.scenarios.has(selection)) unsupported(`select a Scenario; ${selection} is not a Scenario`);
    return selection;
  }
  const roots = rootScenarios(scenario);
  if (roots.length > 1) unsupported("select a Scenario; root Scenarios have no defined order");
  if (!roots.length) unsupported("document declares no Scenario");
  return roots[0]!;
}

/**
 * Expands a Scenario in `previous` order into deeply immutable Steps. A Step whose subject is a Scenario is replaced
 * by that Scenario's whole sequence, each time it is used. Conditions accumulate only along the expansion path: never
 * along `previous`.
 */
export function expandScenario(model: ScenarioModel, scenarioId: Id): readonly ExperienceStep[] {
  return snapshot(expand(model, scenarioId, [], new Set()));
}

function expand(model: ScenarioModel, scenarioId: Id, path: readonly Id[], inherited: ReadonlySet<Id>): ExperienceStep[] {
  return required(model.scenarios, scenarioId, "Scenario").steps.flatMap((stepId) => {
    const step = model.steps.get(stepId)!;
    const scenarioPath = [...path, stepId];
    const effectiveConditions = new Set([...inherited, ...step.conditions]);
    if (step.subjectKind === "scenario") return expand(model, step.subject, scenarioPath, effectiveConditions);
    return [{ scenarioPath, step: stepId, scenario: scenarioId, subject: step.subject, effectiveConditions: [...effectiveConditions].sort() }];
  });
}
