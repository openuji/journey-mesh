import type { ResolvedArtifact, ResolvedEffect } from "@openuji/journey-execution-model";

import { unsupported } from "../../document.js";
import type { Id, UjgModel } from "../../model/model.js";
import { required } from "../refs.js";
import { resolveMessage } from "./l10n.js";

/** The Effect a transition declares, as a list for the plan; a transition without one has none. */
export function resolveTransitionEffects(model: UjgModel, effect: Id | undefined): ResolvedEffect[] {
  return effect === undefined ? [] : [resolveEffect(model, effect)];
}

function resolveEffect(model: UjgModel, effectId: Id): ResolvedEffect {
  const effect = required(model.effects, effectId, "Effect");
  return {
    id: effect.id, label: effect.label, producedRefs: [...effect.produced], consumedRefs: [...effect.consumed],
    produced: effect.produced.map((id) => resolveArtifact(model, id)),
    consumed: effect.consumed.map((id) => resolveArtifact(model, id))
  };
}

function resolveArtifact(model: UjgModel, artifactId: Id): ResolvedArtifact {
  if (!model.artifacts.has(artifactId) && model.effectResources.has(artifactId)) unsupported(`${artifactId}: an EffectResource that is not an Artifact cannot be lowered`);
  const artifact = required(model.artifacts, artifactId, "Artifact");
  if (artifact.sourceTouchpoint !== undefined) required(model.touchpoints, artifact.sourceTouchpoint, "Touchpoint");
  for (const touchpoint of artifact.targetTouchpoints) required(model.touchpoints, touchpoint, "Touchpoint");
  return {
    id: artifact.id, label: artifact.label, nameRef: artifact.name, name: resolveMessage(model, artifact.name),
    sourceTouchpointRef: artifact.sourceTouchpoint, targetTouchpointRefs: [...artifact.targetTouchpoints]
  };
}
