import type { Id, UjgModel } from "../model/model.js";

/** The ConditionalTransitionSets an edge belongs to, in deterministic code-unit order. */
export const conditionSetsOf = (model: Pick<UjgModel, "conditionSets">, edge: Id): readonly Id[] =>
  Object.freeze(
    [...model.conditionSets.values()]
      .filter((set) => set.transitions.includes(edge))
      .map((set) => set.id)
      .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
  );
