import type { FunctionalBudget } from "./clock.js";

/**
 * Host integration for awaited diagnostic delivery: awaited delivery inside `work` pauses the
 * clock that `work` would otherwise use (the functional budget, or a disposal window).
 */
export type JourneyDiagnosticDelivery = Readonly<{
  duringExecution<T>(pause: FunctionalBudget["withoutBudget"], work: () => Promise<T>): Promise<T>;
}>;
