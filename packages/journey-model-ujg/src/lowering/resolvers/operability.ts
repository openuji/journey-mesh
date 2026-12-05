import type { EntryBindingRef, EntryOpening, ResolvedTransitionMaterialization } from "@openuji/journey-execution-model";

import { unsupported } from "../../document.js";
import type { Id, ModelMaterialization, UjgModel } from "../../model/model.js";
import { entryRef, labeledRef, required } from "../refs.js";
import { resolveAccessibleLocator, resolveInputModality } from "./observability.js";

type ResolvedStep = ResolvedTransitionMaterialization["steps"][number];

/** Every TransitionMaterialization of a transition, with its steps in `previousStep` order. */
export function resolveMaterializations(model: UjgModel, transitionId: Id): ResolvedTransitionMaterialization[] {
  return [...model.materializations.values()].filter((item) => item.transition === transitionId).map((item) => resolveMaterialization(model, item));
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
  const step = required(model.materializationSteps, id, "materialization step");
  const moveKind = step.moveKind === undefined ? undefined : required(model.moveKinds, step.moveKind, "move kind");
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
  const bindings = [...model.entryBindings.values()].filter((binding) => binding.entry === entryId);
  if (bindings.length > 1) unsupported(`Expected at most one EntryBinding for ${entryId}, found ${bindings.length}`);
  return bindings.length ? { id: bindings[0].id, label: bindings[0].label, value: bindings[0].value } : undefined;
}

/** The entry and binding an operation opens when the frame to open is not its own entry. */
export function entryOpeningFor(model: UjgModel, entryId: Id): EntryOpening {
  const entryBinding = entryBindingFor(model, entryId);
  if (!entryBinding) unsupported(`${entryId} has no EntryBinding to open`);
  return { entry: entryRef(required(model.entries, entryId, "JourneyEntry")), entryBinding };
}
