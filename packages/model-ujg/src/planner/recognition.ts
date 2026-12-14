// Composition of Observability evidence with Condition eligibility. Intended observable predicates remain objectives;
// only evaluated recognition supplies their truth, at the exact current member in the offering occurrence's scope.
import { ancestry, type Configuration } from "../graph/configuration.js";
import { memberAt } from "../graph/position.js";
import type { UjgModel } from "../model/model.js";
import type { ConditionContext } from "../modules/condition.js";
import { memberSatisfaction, type Recognition } from "../modules/observability.js";
import type { Candidate } from "./kernel.js";

export function recognizedContext(model: UjgModel, recognition: Recognition, configuration: Configuration, candidates: readonly Candidate[], context: ConditionContext): ConditionContext {
  const observable = model.observability.observableConditions;
  if (!observable.size) return context;
  const evidence = new Map<string, Readonly<Record<string, boolean>>>();
  for (const candidate of candidates) {
    const values: Record<string, boolean> = {};
    for (const condition of observable.values()) {
      const current = ancestry(configuration, candidate.source).find((item) => item.member?.collection === condition.collection);
      const satisfaction = memberSatisfaction(recognition, current && memberAt(configuration, current), condition.locators);
      if (satisfaction !== undefined) values[condition.id] = satisfaction;
    }
    evidence.set(candidate.from.vertexOccurrence, values);
  }
  return { intended: context.intended.filter((id) => !observable.has(id)), assumptions: Object.fromEntries(Object.entries(context.assumptions).filter(([id]) => !observable.has(id))), evidence };
}
