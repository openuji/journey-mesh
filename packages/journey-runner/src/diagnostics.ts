import type { FunctionalBudget } from "./clock.js";

/** Host integration for awaited diagnostic delivery, independent of functional execution time. */
export type JourneyDiagnosticDelivery = Readonly<{
  duringExecution<T>(withoutExecutionTimer: FunctionalBudget["withoutBudget"], execute: () => Promise<T>): Promise<T>;
}>;
