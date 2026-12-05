import type { EntryOpening, JourneyPlanOperation } from "@openuji/journey-execution-model";

// The runner stays free of runtime imports, so it applies the execution model's opening rule here.

/** The entry an operation opens when it opens one: its explicit opening, or else its own entry context. */
export function openingOf(operation: JourneyPlanOperation): EntryOpening | undefined {
  if (operation.entryOpening) return operation.entryOpening;
  return operation.entryBinding ? { entry: operation.entry, entryBinding: operation.entryBinding } : undefined;
}

/** Why an operation's opening instruction cannot be followed, if it cannot. */
export function openingProblem(operation: JourneyPlanOperation): string | undefined {
  if (operation.entryOpening && operation.opensEntry !== true) return `Operation ${operation.id} names an entry to open but does not open an entry`;
  if (operation.opensEntry === true && !openingOf(operation)) return `Operation ${operation.id} opens an entry but has no entry binding to open`;
  return undefined;
}
