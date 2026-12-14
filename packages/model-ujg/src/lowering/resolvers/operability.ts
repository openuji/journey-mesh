import type { ResolvedTransitionMaterialization } from "@journey-mesh/execution-model";

import type { UjgModel } from "../../model/model.js";
import { required, type Id } from "../../modules/core.js";
import { matchingMaterializations, type MaterializationQuery, type ModelMaterialization } from "../../modules/operability.js";
import { labeledRef } from "../refs.js";
import { resolveAccessibleLocator, resolveInputModality } from "./observability.js";

type ResolvedStep = ResolvedTransitionMaterialization["steps"][number];

/** The declared TransitionMaterializations that can perform a transition as it is taken. */
export function resolveMaterializations(model: UjgModel, transitionId: Id, query: MaterializationQuery): ResolvedTransitionMaterialization[] {
  return matchingMaterializations(model.operability, transitionId, query).map((item) => resolveMaterialization(model, item));
}

function resolveMaterialization(model: UjgModel, item: ModelMaterialization): ResolvedTransitionMaterialization {
  return {
    ...labeledRef(item), transitionId: item.transition,
    modality: resolveInputModality(model, item.modality),
    ...(item.startLocator ? { startLocator: resolveAccessibleLocator(model, item.startLocator) } : {}),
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
