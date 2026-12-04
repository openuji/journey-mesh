import type { JourneyPlanOperation } from "@openuji/journey-execution-model";
import { declaredEffectIds } from "@openuji/journey-runner";

export { declaredEffectIds };

/**
 * For an environment's `parse()`: reject any effect the plan declares that this environment cannot
 * verify, so a modeled effect fails preflight instead of being skipped at run time.
 */
export function requireEffectCoverage(operations: readonly JourneyPlanOperation[], verifiable: Iterable<string>): void {
  const known = new Set(verifiable);
  const missing = declaredEffectIds(operations).filter((id) => !known.has(id));
  if (missing.length) throw new Error(`No verifier for modeled effect ${missing.join(", ")}`);
}
