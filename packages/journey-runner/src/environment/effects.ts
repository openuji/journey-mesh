import type { JourneyPlanOperation } from "@openuji/journey-execution-model";

/** The effects a plan's transitions declare, in plan order and without duplicates. Each must be verified. */
export function declaredEffectIds(operations: readonly JourneyPlanOperation[]): readonly string[] {
  return [...new Set(operations.flatMap((operation) => operation.kind === "transition" ? operation.effects.map((effect) => effect.id) : []))];
}
