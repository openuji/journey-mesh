import type { GraphModel, Id, ModelTransition } from "./model.js";

/** The Transitions of `journey` that continue from its CompositeState `composite` once a child reaches `exit`. */
export const exitContinuations = (model: GraphModel, journey: Id, composite: Id, exit: Id): readonly ModelTransition[] =>
  model.journeys.get(journey)!.transitions.map((id) => model.transitions.get(id)!)
    .filter((edge) => edge.kind === "transition" && edge.from === composite && edge.fromExit === exit);
