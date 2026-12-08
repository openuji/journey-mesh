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

/** One observer's verification outcome for one plan check in one execution. */
export type JourneyCheckResult = Readonly<{
  checkId: string;
  executionId: string;
  status: "passed" | "failed";
  message?: string;
}>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const nonEmptyString = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

/**
 * The first structural problem of an untrusted check result, phrased to follow "Observer <id> ", or undefined when it
 * is a `JourneyCheckResult`. Which observer may report which check is for the caller to decide.
 */
export function checkResultProblem(raw: unknown): string | undefined {
  if (!isRecord(raw)) return "returned invalid check result";
  const { checkId, executionId, status, message } = raw;
  if (!nonEmptyString(checkId) || !nonEmptyString(executionId)) return "check result must have nonempty checkId and executionId";
  if (status !== "passed" && status !== "failed") return `check ${checkId} has invalid status`;
  if (message !== undefined && typeof message !== "string") return `check ${checkId} message must be a string`;
  return undefined;
}

/** The identity of a check result: one per plan check per execution. */
export const checkResultKey = (checkId: string, executionId: string): string => JSON.stringify([checkId, executionId]);

export type JourneyObserverOutput = Readonly<{
  id: string;
  kind: string;
  measurements: readonly JourneyMeasurement[];
  /** Provider-owned, serializable evidence; interpreted by consumers that know `kind`. */
  evidence: unknown;
  errors: readonly Readonly<{ name: string; message: string }>[];
  /** Results for plan checks this observer is responsible for, one per check per execution that ran `at`. */
  checks?: readonly JourneyCheckResult[];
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

