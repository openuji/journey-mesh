import type { ResolvedArtifact, ResolvedEffect } from "@journey-mesh/execution-model";

import { unsupported } from "../../errors.js";
import type { UjgModel } from "../../model/model.js";
import type { Id } from "../../modules/core.js";
import { required } from "../refs.js";
import { resolveMessage } from "./l10n.js";

/** The Effect a transition declares, as a list for the plan; a transition without one has none. */
export function resolveTransitionEffects(model: UjgModel, effect: Id | undefined): ResolvedEffect[] {
  return effect === undefined ? [] : [resolveEffect(model, effect)];
}

function resolveEffect(model: UjgModel, effectId: Id): ResolvedEffect {
  const effect = required(model.effect.effects, effectId, "Effect");
  return {
    id: effect.id, label: effect.label, producedRefs: [...effect.produced], consumedRefs: [...effect.consumed],
    produced: effect.produced.map((id) => resolveArtifact(model, id)),
    consumed: effect.consumed.map((id) => resolveArtifact(model, id))
  };
}

function resolveArtifact(model: UjgModel, artifactId: Id): ResolvedArtifact {
  if (!model.artifact.artifacts.has(artifactId) && model.effect.effectResources.has(artifactId)) unsupported(`${artifactId}: an EffectResource that is not an Artifact cannot be lowered`);
  const artifact = required(model.artifact.artifacts, artifactId, "Artifact");
  if (artifact.sourceTouchpoint !== undefined) required(model.surface.touchpoints, artifact.sourceTouchpoint, "Touchpoint");
  for (const touchpoint of artifact.targetTouchpoints) required(model.surface.touchpoints, touchpoint, "Touchpoint");
  return {
    id: artifact.id, label: artifact.label, nameRef: artifact.name, name: resolveMessage(model, artifact.name),
    sourceTouchpointRef: artifact.sourceTouchpoint, targetTouchpointRefs: [...artifact.targetTouchpoints]
  };
}
