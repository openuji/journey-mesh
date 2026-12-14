import type {
  AccessibleFeature, LabeledRef, ResolvedAccessibleLocator, ResolvedInputModality, ResolvedInputModalityProfile,
  ResolvedObservationBinding, ResolvedStateObservation, ResolvedStateObservationTarget, ResolvedSurfaceInstanceResolver,
  ResolvedTransitionObservation
} from "@journey-mesh/execution-model";

import { invalid, unsupported } from "../../errors.js";
import type { UjgModel } from "../../model/model.js";
import { required, type Id } from "../../modules/core.js";
import { resolveMessage } from "../../modules/l10n.js";
import type { ModelObservationBinding } from "../../modules/observability.js";
import type { ModelSurface } from "../../surface/model.js";
import { labeledRef } from "../refs.js";

/** Events that observe a State being present or absent, rather than a Command being invoked. */
const stateObservationEventIds = new Set(["urn:observation-event:presence", "urn:observation-event:absence"]);

export function surfaceFor(model: UjgModel, graphNode: Id): ModelSurface {
  const surfaces = [...model.surface.surfaces.values()].filter((surface) => surface.graphNode === graphNode);
  if (surfaces.length !== 1) unsupported(`Expected one Surface for ${graphNode}, found ${surfaces.length}`);
  return surfaces[0];
}

export const surfaceRef = (model: UjgModel, graphNode: Id): LabeledRef => labeledRef(surfaceFor(model, graphNode));

const bindingsFor = (model: UjgModel, surface: Id): ModelObservationBinding[] =>
  [...model.observability.observationBindings.values()].filter((binding) => binding.surface === surface);

export function resolveStateObservationTarget(model: UjgModel, stateId: Id): ResolvedStateObservationTarget {
  const observation = resolveStateObservation(model, stateId);
  return { observation, expectedMatchCount: observation.expectedMatchCount, bindings: observation.bindings };
}

const stateBindingsFor = (model: UjgModel, surface: Id) => bindingsFor(model, surface).filter((binding) => stateObservationEventIds.has(binding.event));

/** Why a State cannot be observed as required: no single Surface, or no single state binding with a match count. */
export function stateObservationProblem(model: UjgModel, stateId: Id): string | undefined {
  const surfaces = [...model.surface.surfaces.values()].filter((surface) => surface.graphNode === stateId);
  if (surfaces.length !== 1) return `Expected one Surface for ${stateId}, found ${surfaces.length}`;
  const bindings = stateBindingsFor(model, surfaces[0].id);
  if (bindings.length === 0) return `No state ObservationBinding found for surface ${surfaces[0].id}`;
  if (bindings.length !== 1) return `Expected one state ObservationBinding for surface ${surfaces[0].id}, found ${bindings.length}`;
  if (bindings[0].expectedMatchCount === undefined) return `State ObservationBinding ${bindings[0].id} must declare expectedMatchCount`;
  return undefined;
}

function resolveStateObservation(model: UjgModel, stateId: Id): ResolvedStateObservation {
  const state = required(model.graph.vertices, stateId, "State");
  if (state.kind !== "state") invalid(`Expected ${stateId} to be State`);
  const problem = stateObservationProblem(model, stateId);
  if (problem !== undefined) unsupported(problem);
  const surface = surfaceFor(model, stateId);
  const bindings = stateBindingsFor(model, surface.id).map((binding) => resolveObservationBinding(model, binding));
  return {
    stateId: state.id, stateLabel: state.label, surfaceId: surface.id, surfaceLabel: surface.label,
    expectedMatchCount: bindings[0].expectedMatchCount!, bindings
  };
}

/**
 * The Command Surface observation and the activation ObservationEvent's required InputModalityProfiles.
 * Knows only Surface and Observability — never Graph endpoints, transition identity, or effects.
 */
export function resolveCommandObservation(
  model: UjgModel,
  commandId: Id
): Readonly<{ observation: ResolvedTransitionObservation; requiredInputModalityProfiles: readonly ResolvedInputModalityProfile[] }> {
  const surface = surfaceFor(model, commandId);
  const activations = bindingsFor(model, surface.id).filter((binding) => !stateObservationEventIds.has(binding.event));
  if (activations.length !== 1) unsupported(`Expected one activation ObservationBinding for surface ${surface.id}, found ${activations.length}`);
  const event = required(model.observability.observationEvents, activations[0].event, "ObservationEvent");
  return {
    observation: {
      surface: labeledRef(surface),
      event: labeledRef(event),
      bindings: [resolveObservationBinding(model, activations[0])]
    },
    requiredInputModalityProfiles: event.requiredInputModalityProfiles.map((id) => resolveInputModalityProfile(model, id))
  };
}

export function resolveObservationBinding(model: UjgModel, binding: ModelObservationBinding): ResolvedObservationBinding {
  const event = required(model.observability.observationEvents, binding.event, "ObservationEvent");
  return {
    id: binding.id, label: binding.label, surfaceId: binding.surface, eventId: event.id, eventLabel: event.label,
    expectedMatchCount: binding.expectedMatchCount,
    requiredInputModalityProfiles: event.requiredInputModalityProfiles.map((id) => resolveInputModalityProfile(model, id)),
    locators: binding.locators.map((id) => resolveAccessibleLocator(model, id)),
    surfaceInstanceResolver: binding.instanceResolver === undefined ? undefined : resolveSurfaceInstanceResolver(model, binding.instanceResolver)
  };
}

export function resolveAccessibleLocator(model: UjgModel, locatorId: Id, seen: readonly Id[] = []): ResolvedAccessibleLocator {
  if (seen.includes(locatorId)) invalid(`Cycle detected in AccessibleLocator context chain: ${[...seen, locatorId].join(" -> ")}`);
  const locator = required(model.observability.locators, locatorId, "AccessibleLocator");
  if (locator.kind === "custom") {
    if (!locator.extensions) unsupported(`CustomLocator ${locatorId} must declare extensions`);
    return { id: locatorId, label: locator.label, extensions: locator.extensions as Record<string, unknown>, features: [], contexts: [] };
  }
  if (locator.relations.length) unsupported(`AccessibleLocator ${locatorId}: relation lowering is not implemented`);
  return {
    id: locator.id, label: locator.label, role: locator.role,
    accessibleName: resolveMessage(model.l10n, locator.accessibleName), accessibleDescription: resolveMessage(model.l10n, locator.accessibleDescription),
    features: locator.features.map((id) => resolveAccessibleFeature(model, id)),
    contexts: locator.contexts.map((id) => resolveAccessibleLocator(model, id, [...seen, locatorId]))
  };
}

function resolveSurfaceInstanceResolver(model: UjgModel, resolverId: Id): ResolvedSurfaceInstanceResolver {
  const resolver = required(model.observability.instanceResolvers, resolverId, "SurfaceInstanceResolver");
  return { id: resolver.id, label: resolver.label, instanceKeyFeature: resolveAccessibleFeature(model, resolver.feature) };
}

function resolveAccessibleFeature(model: UjgModel, featureId: Id): AccessibleFeature {
  const feature = required(model.observability.features, featureId, "AccessibleFeature");
  if (feature.name === undefined) invalid(`Missing ${featureId}.accessibleFeatureName`);
  if (feature.value === undefined) invalid(`Missing ${featureId}.accessibleFeatureValue`);
  return { id: feature.id, label: feature.label, name: feature.name, value: feature.value };
}

function resolveInputModalityProfile(model: UjgModel, id: Id): ResolvedInputModalityProfile {
  const inputModalityProfile = required(model.observability.inputModalityProfiles, id, "InputModalityProfile");
  return { id, label: inputModalityProfile.label, modalities: inputModalityProfile.modalities.map((modality) => resolveInputModality(model, modality)) };
}

export function resolveInputModality(model: UjgModel, modalityId: Id): ResolvedInputModality {
  const modality = required(model.observability.inputModalities, modalityId, "InputModality");
  return { id: modality.id, label: modality.label };
}
