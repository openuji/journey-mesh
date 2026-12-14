import type { EntryBindingRef, EntryOpening, ResolvedTransitionMaterialization } from "@journey-mesh/execution-model";

import { unsupported } from "../../errors.js";
import type { UjgModel } from "../../model/model.js";
import { required, type Id } from "../../modules/core.js";
import { matchingMaterializations, type MaterializationQuery, type ModelMaterialization } from "../../modules/operability.js";
import { entryRef, labeledRef } from "../refs.js";
import { resolveAccessibleLocator, resolveInputModality } from "./observability.js";

type ResolvedStep = ResolvedTransitionMaterialization["steps"][number];

/** Declared TransitionMaterializations of a transition matching optional direction and active source States. */
export function resolveMaterializations(
  model: UjgModel,
  transitionId: Id,
  query?: MaterializationQuery
): ResolvedTransitionMaterialization[] {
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

/** The EntryBinding that opens an entry, if one is declared. */
export function entryBindingFor(model: UjgModel, entryId: Id): EntryBindingRef | undefined {
  const bindings = [...model.entryBinding.entryBindings.values()].filter((binding) => binding.entry === entryId);
  if (bindings.length > 1) unsupported(`Expected at most one EntryBinding for ${entryId}, found ${bindings.length}`);
  return bindings.length ? { id: bindings[0].id, label: bindings[0].label, value: bindings[0].value } : undefined;
}

/** The entry and binding an operation opens when the frame to open is not its own entry. */
export function entryOpeningFor(model: UjgModel, entryId: Id): EntryOpening {
  const entryBinding = entryBindingFor(model, entryId);
  if (!entryBinding) unsupported(`${entryId} has no EntryBinding to open`);
  return { entry: entryRef(required(model.graph.entries, entryId, "JourneyEntry")), entryBinding };
}
