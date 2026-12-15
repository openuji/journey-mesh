import type { JourneyStep } from "@journey-mesh/execution-model";

/** The effects a path's transitions declare, in order and without duplicates. Each must be verified. */
export function declaredEffectIds(steps: readonly JourneyStep[]): readonly string[] {
  return [...new Set(steps.flatMap((step) => step.kind === "transition" || step.kind === "required-movement" ? step.effects.map((effect) => effect.id) : []))];
}
