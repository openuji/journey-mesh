import type {
  AccessibleFeature, ResolvedAccessibleLocator, ResolvedInputModality, ResolvedInputModalityProfile, ResolvedObservationBinding,
  ResolvedSurfaceInstanceResolver, ResolvedTransitionObservation, StatePlanOperation
} from "@journey-mesh/execution-model";

import { invalid, unsupported } from "../../errors.js";
import type { UjgModel } from "../../model/model.js";
import { required, type Id, type Labeled } from "../../modules/core.js";
import { resolveMessage } from "../../modules/l10n.js";
import { scopedLocatorExtension, type ModelObservationBinding, type ScopedLocator } from "../../modules/observability.js";
import { surfacesByNode, type ModelSurface } from "../../surface/model.js";
import { labeledRef } from "../refs.js";

/** Events that observe a State being present or absent, rather than a Command being invoked. */
const stateObservationEventIds = new Set(["urn:observation-event:presence", "urn:observation-event:absence"]);

function surfaceFor(model: UjgModel, graphNode: Id, refuse: (problem: string) => never = unsupported): ModelSurface {
  const surfaces = surfacesByNode(model.surface).get(graphNode) ?? [];
  if (surfaces.length !== 1) refuse(`Expected one Surface for ${graphNode}, found ${surfaces.length}`);
  return surfaces[0]!;
}

const bindingsFor = (model: UjgModel, surface: Id): ModelObservationBinding[] =>
  [...model.observability.observationBindings.values()].filter((binding) => binding.surface === surface);

/** How a State is observed; a State that cannot be observed as required is refused, naming `where` in the walk. */
export function resolveStateObservation(model: UjgModel, state: Labeled, where: string | undefined): Pick<StatePlanOperation, "surface" | "target"> {
  const refuse = (problem: string) => unsupported(where === undefined ? problem : `${where}: ${problem}`);
  const surface = surfaceFor(model, state.id, refuse);
  const declared = bindingsFor(model, surface.id).filter((binding) => stateObservationEventIds.has(binding.event));
  if (!declared.length) refuse(`No state ObservationBinding found for surface ${surface.id}`);
  if (declared.length !== 1) refuse(`Expected one state ObservationBinding for surface ${surface.id}, found ${declared.length}`);
  const { id, expectedMatchCount } = declared[0]!;
  if (expectedMatchCount === undefined) return refuse(`State ObservationBinding ${id} must declare expectedMatchCount`);
  const bindings = declared.map((binding) => resolveObservationBinding(model, binding));
  const observation = { stateId: state.id, stateLabel: state.label, surfaceId: surface.id, surfaceLabel: surface.label, expectedMatchCount, bindings };
  return { surface: labeledRef(surface), target: { observation, expectedMatchCount, bindings } };
}

/** How the activation of a Command is observed. Knows only Surface and Observability: no Graph endpoints and no effects. */
export function resolveCommandObservation(model: UjgModel, commandId: Id): ResolvedTransitionObservation {
  const surface = surfaceFor(model, commandId);
  const activations = bindingsFor(model, surface.id).filter((binding) => !stateObservationEventIds.has(binding.event));
  if (activations.length !== 1) unsupported(`Expected one activation ObservationBinding for surface ${surface.id}, found ${activations.length}`);
  const event = required(model.observability.observationEvents, activations[0].event, "ObservationEvent");
  return { surface: labeledRef(surface), event: labeledRef(event), bindings: [resolveObservationBinding(model, activations[0])] };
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
    const scoped = locator.extensions[scopedLocatorExtension] as ScopedLocator | undefined;
    if (scoped) return resolveScopedLocator(model, locatorId, locator.label, scoped, seen);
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

/** A locator inside the members around it: the locator it names, with those members as the outermost of its contexts. */
function resolveScopedLocator(model: UjgModel, id: Id, label: string | undefined, { within, locator }: ScopedLocator, seen: readonly Id[]): ResolvedAccessibleLocator {
  if (!Array.isArray(within) || typeof locator !== "string" || within.some((item) => typeof item !== "string")) invalid(`${id} must scope a locator by the locators of the members around it`);
  const inner = resolveAccessibleLocator(model, locator, [...seen, id]);
  return { ...inner, id, ...(label === undefined ? {} : { label }), contexts: [...within.map((outer) => resolveAccessibleLocator(model, outer, [...seen, id])), ...inner.contexts] };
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
