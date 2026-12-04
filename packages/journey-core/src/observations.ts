/** Detached data observers produce for a run record. No model or runtime handles, and no presentation data. */
export type MeasurementScope = Readonly<{
  runId: string;
  executionId: string;
  inputModeId: string;
  operationIds: readonly string[];
}>;

export type JourneyMeasurement = Readonly<{
  id: string;
  label: string;
  method: string;
  unit: string;
  aggregation: string;
  scope: MeasurementScope;
  status: "available" | "partial" | "unavailable" | "not-applicable";
  value: number | boolean | string | null;
  reason?: string;
}>;

export type JourneyObserverOutput = Readonly<{
  id: string;
  kind: string;
  measurements: readonly JourneyMeasurement[];
  /** Provider-owned, serializable evidence; interpreted by consumers that know `kind`. */
  evidence: unknown;
  errors: readonly Readonly<{ name: string; message: string }>[];
}>;

/**
 * One executor command, not a modeled transition. An executor that performs a declared
 * materialization records one command per step and names the step and the gesture it used.
 */
export type JourneyInputAction = Readonly<{
  id: string;
  runId: string;
  executionId: string;
  inputModeId: string;
  operationId: string;
  modalityId: string;
  command: string;
  /** IRI of the TransitionMaterialization being performed, when there is one. */
  materializationId?: string;
  /** IRI of the materialization step this command performs. */
  stepId?: string;
  /** The concrete platform gesture, such as a key name or a pointer press. */
  gesture?: string;
  /** A persisted measurement unit: it keeps its name from before executors were called adapters. */
  unit: "adapter-command";
  status: "attempted" | "completed" | "failed";
  error?: Readonly<{ name: string; message: string }>;
}>;

export type Immutable<T> = T extends readonly (infer U)[]
  ? readonly Immutable<U>[]
  : T extends object ? { readonly [K in keyof T]: Immutable<T[K]> } : T;

/** Detach before freezing so caller-owned data is never frozen in place. */
export function immutableSnapshot<T>(value: T): Immutable<T> {
  const copy = structuredClone(value);
  const freeze = (item: unknown): void => {
    if (item !== null && typeof item === "object") {
      Object.values(item).forEach(freeze);
      Object.freeze(item);
    }
  };
  freeze(copy);
  return copy as Immutable<T>;
}
