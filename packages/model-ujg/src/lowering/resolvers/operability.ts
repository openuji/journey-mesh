import type { ResolvedTransitionMaterialization, TransitionInputInteraction } from "@journey-mesh/execution-model";

import type { UjgModel } from "../../model/model.js";
import { required, type Id, type Table } from "../../modules/core.js";
import { matchingMaterializations, type MaterializationEndpoints, type MaterializationQuery, type ModelMaterialization } from "../../modules/operability.js";
import { labeledRef } from "../refs.js";
import { resolveAccessibleLocator, resolveInputModality } from "./observability.js";

type ResolvedStep = ResolvedTransitionMaterialization["steps"][number];

/** The declared ways to perform a transition as it is taken, and those to go on with after one of them failed. */
export function resolveMaterializations(model: UjgModel, transitionId: Id, query: MaterializationQuery & MaterializationEndpoints): Pick<TransitionInputInteraction, "materializations" | "fallbacks"> {
  const resolved = (declared: Table<ModelMaterialization>) => matchingMaterializations(declared, transitionId, query).map((item) => resolveMaterialization(model, item));
  const fallbacks = resolved(model.operability.fallbacks);
  return { materializations: resolved(model.operability.materializations), ...(fallbacks.length ? { fallbacks } : {}) };
}

function resolveMaterialization(model: UjgModel, item: ModelMaterialization): ResolvedTransitionMaterialization {
  return {
    ...labeledRef(item), transitionId: item.transition,
    modality: resolveInputModality(model, item.modality),
    ...(item.startLocator ? { startLocator: resolveAccessibleLocator(model, item.startLocator) } : {}),
    ...(item.sourceLocator ? { sourceLocator: resolveAccessibleLocator(model, item.sourceLocator) } : {}),
    ...(item.destinationLocator ? { destinationLocator: resolveAccessibleLocator(model, item.destinationLocator) } : {}),
    ...(item.sourceState ? { sourceStateId: item.sourceState } : {}),
    ...(item.direction ? { direction: item.direction } : {}),
    ...(item.extensions ? { extensions: item.extensions as Record<string, unknown> } : {}),
    steps: item.steps.map((id) => resolveStep(model, id))
  };
}

function resolveStep(model: UjgModel, id: Id): ResolvedStep {
  const step = required(model.operability.materializationSteps, id, "materialization step");
  const moveKind = step.moveKind === undefined ? undefined : required(model.operability.moveKinds, step.moveKind, "move kind");
  return {
    ...labeledRef(step), kind: step.kind,
    ...(step.previous ? { previousStepId: step.previous } : {}),
    ...(step.locator ? { locator: resolveAccessibleLocator(model, step.locator) } : {}),
    ...(moveKind ? { moveKind: { ...labeledRef(moveKind), type: moveKind.kind } } : {}),
    ...(step.extensions ? { extensions: step.extensions as Record<string, unknown> } : {})
  };
}
