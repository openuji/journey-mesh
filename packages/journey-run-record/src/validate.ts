import { assertJsonValue, type JourneyMeasurement, type JourneyObserverOutput } from "@openuji/journey-core";
import type { JourneyPlan, JourneyPlanOperationKind } from "@openuji/journey-execution-model";
import { knownFields, nonemptyString, oneOf, optionalNonemptyString, plainObject, safeInteger, sourceIdentity } from "@openuji/journey-plugin";
import type { ExecutionResult, JourneyExecutionEvidence, JourneyInputModeAssessment, JourneyOutcome, JourneyRunError, ResourceDisposition, RunResult } from "@openuji/journey-runner";
import { validateHref } from "./paths.js";
import { assertPublishableProvenance } from "./sanitize.js";
import { runRecordFormat, runRecordVersion, testRecordFormat, type EvidenceFile, type JourneySegment, type JourneyView, type RunRecord, type SuiteRun, type TestEntry, type TestRecord } from "./types.js";
import { testPassed } from "./verdict.js";

const operationKinds: readonly JourneyPlanOperationKind[] = ["state", "transition", "control-flow"];
const parseOperationKind = oneOf(operationKinds, "operationKind");
const parseMeasurementStatus = oneOf(["available", "partial", "unavailable", "not-applicable"] as const, "measurement.status");

function requireBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${label} must be a boolean`);
  return value;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} must be a string`);
  return value;
}

function requireArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value;
}

function validatePersistedError(raw: unknown, label: string): JourneyRunError {
  const item = plainObject(raw, label);
  if (item.stack !== undefined) throw new Error(`${label} must not persist a stack trace`);
  knownFields(item, ["name", "message"], label);
  requireString(item.name, `${label}.name`);
  requireString(item.message, `${label}.message`);
  return item as JourneyRunError;
}

function validateArtifactScope(raw: unknown, label: string): void {
  const item = plainObject(raw, label);
  knownFields(item, ["runId", "executionId", "inputModeId", "operationId"], label);
  nonemptyString(item.runId, `${label}.runId`);
  nonemptyString(item.executionId, `${label}.executionId`);
  nonemptyString(item.inputModeId, `${label}.inputModeId`);
  optionalNonemptyString(item.operationId, `${label}.operationId`);
}

function validateEvidenceFile(raw: unknown, label: string): EvidenceFile {
  const item = plainObject(raw, label);
  knownFields(item, ["name", "href", "contentType", "scope", "format"], label);
  nonemptyString(item.name, `${label}.name`);
  validateHref(nonemptyString(item.href, `${label}.href`));
  nonemptyString(item.contentType, `${label}.contentType`);
  optionalNonemptyString(item.format, `${label}.format`);
  if (item.scope !== undefined) validateArtifactScope(item.scope, `${label}.scope`);
  return item as EvidenceFile;
}

function validateOutcome(raw: unknown, label: string): JourneyOutcome {
  const item = plainObject(raw, label);
  if (item.kind === "passed") {
    knownFields(item, ["kind"], label);
    return item as JourneyOutcome;
  }
  if (item.kind === "failed") {
    knownFields(item, ["kind", "error"], label);
    validatePersistedError(item.error, `${label}.error`);
    return item as JourneyOutcome;
  }
  throw new Error(`${label}.kind must be passed or failed`);
}

function validateInputModeDescriptor(raw: unknown, label: string): void {
  const item = plainObject(raw, label);
  knownFields(item, ["id", "label"], label);
  nonemptyString(item.id, `${label}.id`);
  if (item.label !== undefined) requireString(item.label, `${label}.label`);
}

function validateAssessment(raw: unknown, label: string): JourneyInputModeAssessment {
  const item = plainObject(raw, label);
  validateInputModeDescriptor(item.inputMode, `${label}.inputMode`);
  if (item.kind === "applicable") {
    knownFields(item, ["kind", "inputMode"], label);
    return item as JourneyInputModeAssessment;
  }
  if (item.kind === "not-applicable") {
    knownFields(item, ["kind", "inputMode", "reason"], label);
    requireString(item.reason, `${label}.reason`);
    return item as JourneyInputModeAssessment;
  }
  if (item.kind === "failed") {
    knownFields(item, ["kind", "inputMode", "error"], label);
    validatePersistedError(item.error, `${label}.error`);
    return item as JourneyInputModeAssessment;
  }
  throw new Error(`${label}.kind must be applicable, not-applicable, or failed`);
}

function validateResourceDisposition(raw: unknown, label: string): ResourceDisposition {
  const item = plainObject(raw, label);
  if (item.kind === "released") {
    knownFields(item, ["kind"], label);
    return item as ResourceDisposition;
  }
  if (item.kind === "unknown") {
    knownFields(item, ["kind", "errors"], label);
    const errors = requireArray(item.errors, `${label}.errors`);
    errors.forEach((error, index) => validatePersistedError(error, `${label}.errors[${index}]`));
    return item as ResourceDisposition;
  }
  throw new Error(`${label}.kind must be released or unknown`);
}

function validatePlan(raw: unknown, label: string): { plan: JourneyPlan; operationIds: Set<string> } {
  const item = plainObject(raw, label);
  nonemptyString(item.id, `${label}.id`);
  const operations = requireArray(item.operations, `${label}.operations`);
  const operationIds = new Set<string>();
  for (const [index, entry] of operations.entries()) {
    const opLabel = `${label}.operations[${index}]`;
    const op = plainObject(entry, opLabel);
    const id = nonemptyString(op.id, `${opLabel}.id`);
    if (operationIds.has(id)) throw new Error(`Duplicate operation id ${id} in ${label}`);
    operationIds.add(id);
    safeInteger(op.sequence, `${opLabel}.sequence`, 0);
    parseOperationKind(op.kind);
    nonemptyString(op.actorId, `${opLabel}.actorId`);
    nonemptyString(op.touchpointId, `${opLabel}.touchpointId`);
    const entryRef = plainObject(op.entry, `${opLabel}.entry`);
    nonemptyString(entryRef.id, `${opLabel}.entry.id`);
    nonemptyString(entryRef.stateId, `${opLabel}.entry.stateId`);
  }
  return { plan: item as unknown as JourneyPlan, operationIds };
}

function validateExecutions(raw: unknown, label: string): { executions: readonly ExecutionResult[]; byId: Map<string, string> } {
  const items = requireArray(raw, label);
  const byId = new Map<string, string>();
  const executions: ExecutionResult[] = [];
  for (const [index, entry] of items.entries()) {
    const itemLabel = `${label}[${index}]`;
    const item = plainObject(entry, itemLabel);
    knownFields(item, ["executionId", "inputModeId", "outcome"], itemLabel);
    const executionId = nonemptyString(item.executionId, `${itemLabel}.executionId`);
    if (byId.has(executionId)) throw new Error(`Duplicate executionId ${executionId} in ${label}`);
    const inputModeId = nonemptyString(item.inputModeId, `${itemLabel}.inputModeId`);
    validateOutcome(item.outcome, `${itemLabel}.outcome`);
    byId.set(executionId, inputModeId);
    executions.push(item as ExecutionResult);
  }
  return { executions, byId };
}

function validateExecutionEvidence(
  raw: unknown,
  executionsById: ReadonlyMap<string, string>,
  operationIds: ReadonlySet<string>,
  label: string
): readonly JourneyExecutionEvidence[] {
  const items = requireArray(raw, label);
  for (const [index, entry] of items.entries()) {
    const itemLabel = `${label}[${index}]`;
    const item = plainObject(entry, itemLabel);
    knownFields(item, ["executionId", "inputModeId", "operations"], itemLabel);
    const executionId = nonemptyString(item.executionId, `${itemLabel}.executionId`);
    const inputModeId = nonemptyString(item.inputModeId, `${itemLabel}.inputModeId`);
    if (executionsById.get(executionId) !== inputModeId) {
      throw new Error(`${itemLabel} references unknown execution ${executionId} (${inputModeId})`);
    }
    const ops = requireArray(item.operations, `${itemLabel}.operations`);
    for (const [opIndex, opEntry] of ops.entries()) {
      const opLabel = `${itemLabel}.operations[${opIndex}]`;
      const op = plainObject(opEntry, opLabel);
      knownFields(op, ["operationId", "operationKind", "source", "executor", "outcome"], opLabel);
      const operationId = nonemptyString(op.operationId, `${opLabel}.operationId`);
      if (!operationIds.has(operationId)) throw new Error(`${opLabel} references unknown operation ${operationId}`);
      parseOperationKind(op.operationKind);
      validateOutcome(op.outcome, `${opLabel}.outcome`);
    }
  }
  return items as readonly JourneyExecutionEvidence[];
}

function validateResult(raw: unknown, planId: string, operationIds: ReadonlySet<string>, label: string): { result: RunResult; executionsById: Map<string, string> } {
  const item = plainObject(raw, label);
  knownFields(item, ["resourceDisposition", "ok", "runId", "plan", "assessments", "executions", "evidence", "errors", "observerErrors"], label);
  validateResourceDisposition(item.resourceDisposition, `${label}.resourceDisposition`);
  const ok = requireBoolean(item.ok, `${label}.ok`);
  nonemptyString(item.runId, `${label}.runId`);
  const resultPlan = plainObject(item.plan, `${label}.plan`);
  if (nonemptyString(resultPlan.id, `${label}.plan.id`) !== planId) {
    throw new Error(`${label}.plan.id does not match plan.id`);
  }
  const assessments = requireArray(item.assessments, `${label}.assessments`).map((entry, index) => validateAssessment(entry, `${label}.assessments[${index}]`));
  const { executions, byId } = validateExecutions(item.executions, `${label}.executions`);
  const evidence = plainObject(item.evidence, `${label}.evidence`);
  knownFields(evidence, ["executions"], `${label}.evidence`);
  validateExecutionEvidence(evidence.executions, byId, operationIds, `${label}.evidence.executions`);
  const errors = requireArray(item.errors, `${label}.errors`).map((error, index) => validatePersistedError(error, `${label}.errors[${index}]`));
  if (item.observerErrors !== undefined) {
    requireArray(item.observerErrors, `${label}.observerErrors`).forEach((error, index) => validatePersistedError(error, `${label}.observerErrors[${index}]`));
  }
  if (ok && (errors.length > 0 || assessments.some((a) => a.kind === "failed") || executions.some((e) => e.outcome.kind === "failed"))) {
    throw new Error(`${label}.ok cannot be true when errors, failed assessments, or failed executions exist`);
  }
  return { result: item as unknown as RunResult, executionsById: byId };
}

function validateMeasurementValue(value: unknown, label: string): void {
  if (value === null || typeof value === "boolean" || typeof value === "string") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  throw new Error(`${label} must be a finite number, boolean, string, or null`);
}

function validateMeasurement(
  raw: unknown,
  runId: string,
  executionsById: ReadonlyMap<string, string>,
  operationIds: ReadonlySet<string>,
  seenKeys: Set<string>,
  label: string
): JourneyMeasurement {
  const item = plainObject(raw, label);
  knownFields(item, ["id", "label", "method", "unit", "aggregation", "scope", "status", "value", "reason"], label);
  const id = nonemptyString(item.id, `${label}.id`);
  nonemptyString(item.label, `${label}.label`);
  nonemptyString(item.method, `${label}.method`);
  nonemptyString(item.unit, `${label}.unit`);
  nonemptyString(item.aggregation, `${label}.aggregation`);
  parseMeasurementStatus(item.status);
  validateMeasurementValue(item.value, `${label}.value`);
  if (item.reason !== undefined) requireString(item.reason, `${label}.reason`);
  const scope = plainObject(item.scope, `${label}.scope`);
  knownFields(scope, ["runId", "executionId", "inputModeId", "operationIds"], `${label}.scope`);
  if (nonemptyString(scope.runId, `${label}.scope.runId`) !== runId) throw new Error(`${label}.scope.runId does not match result.runId`);
  const executionId = nonemptyString(scope.executionId, `${label}.scope.executionId`);
  const inputModeId = nonemptyString(scope.inputModeId, `${label}.scope.inputModeId`);
  if (executionsById.get(executionId) !== inputModeId) throw new Error(`${label}.scope references unknown execution ${executionId}`);
  for (const [opIndex, opId] of requireArray(scope.operationIds, `${label}.scope.operationIds`).entries()) {
    const resolved = nonemptyString(opId, `${label}.scope.operationIds[${opIndex}]`);
    if (!operationIds.has(resolved)) throw new Error(`${label}.scope references unknown operation ${resolved}`);
  }
  const key = JSON.stringify([id, executionId]);
  if (seenKeys.has(key)) throw new Error(`Duplicate measurement ${id} for execution ${executionId}`);
  seenKeys.add(key);
  return item as unknown as JourneyMeasurement;
}

function validateObserverOutput(
  raw: unknown,
  runId: string,
  executionsById: ReadonlyMap<string, string>,
  operationIds: ReadonlySet<string>,
  seenIds: Set<string>,
  label: string
): JourneyObserverOutput {
  const item = plainObject(raw, label);
  knownFields(item, ["id", "kind", "measurements", "evidence", "errors"], label);
  const id = nonemptyString(item.id, `${label}.id`);
  if (seenIds.has(id)) throw new Error(`Duplicate observer output ${id}`);
  seenIds.add(id);
  nonemptyString(item.kind, `${label}.kind`);
  const seenKeys = new Set<string>();
  requireArray(item.measurements, `${label}.measurements`).forEach((metric, index) =>
    validateMeasurement(metric, runId, executionsById, operationIds, seenKeys, `${label}.measurements[${index}]`)
  );
  assertJsonValue(item.evidence, `${label}.evidence`);
  requireArray(item.errors, `${label}.errors`).forEach((error, index) => validatePersistedError(error, `${label}.errors[${index}]`));
  return item as unknown as JourneyObserverOutput;
}

function validateViews(raw: unknown, label: string): Readonly<Record<string, JourneyView>> {
  const views = plainObject(raw, label);
  for (const [key, entry] of Object.entries(views)) {
    const viewLabel = `${label}.${key}`;
    const view = plainObject(entry, viewLabel);
    knownFields(view, ["format", "document"], viewLabel);
    nonemptyString(view.format, `${viewLabel}.format`);
    assertJsonValue(view.document, `${viewLabel}.document`);
  }
  return views as Readonly<Record<string, JourneyView>>;
}

function validateSegments(raw: unknown, views: Readonly<Record<string, JourneyView>>, label: string): readonly JourneySegment[] {
  const items = requireArray(raw, label);
  const seenIds = new Set<string>();
  for (const [index, entry] of items.entries()) {
    const itemLabel = `${label}[${index}]`;
    const segment = plainObject(entry, itemLabel);
    knownFields(segment, ["id", "journeyId", "executor", "view"], itemLabel);
    const id = nonemptyString(segment.id, `${itemLabel}.id`);
    if (seenIds.has(id)) throw new Error(`Duplicate segment ${id} in ${label}`);
    seenIds.add(id);
    nonemptyString(segment.journeyId, `${itemLabel}.journeyId`);
    nonemptyString(segment.executor, `${itemLabel}.executor`);
    const view = optionalNonemptyString(segment.view, `${itemLabel}.view`);
    if (view !== undefined && !Object.hasOwn(views, view)) {
      throw new Error(`${itemLabel}.view references unknown view ${view}`);
    }
  }
  return items as readonly JourneySegment[];
}

function validateTestEntries(raw: unknown, label: string): readonly TestEntry[] {
  const items = requireArray(raw, label);
  const seenIds = new Set<string>();
  for (const [index, entry] of items.entries()) {
    const itemLabel = `${label}[${index}]`;
    const item = plainObject(entry, itemLabel);
    knownFields(item, ["id", "ok", "href"], itemLabel);
    const id = nonemptyString(item.id, `${itemLabel}.id`);
    if (seenIds.has(id)) throw new Error(`Duplicate test entry ${id} in ${label}`);
    seenIds.add(id);
    requireBoolean(item.ok, `${itemLabel}.ok`);
    validateHref(nonemptyString(item.href, `${itemLabel}.href`));
  }
  return items as readonly TestEntry[];
}

function validateRunSummary(item: Record<string, unknown>, label: string): { ok: boolean; errors: readonly JourneyRunError[] } {
  if (item.label !== undefined) nonemptyString(item.label, `${label}.label`);
  if (item.target !== undefined) sourceIdentity(item.target);
  const ok = requireBoolean(item.ok, `${label}.ok`);
  nonemptyString(item.startedAt, `${label}.startedAt`);
  nonemptyString(item.finishedAt, `${label}.finishedAt`);
  const errors = requireArray(item.errors, `${label}.errors`).map((error, index) => validatePersistedError(error, `${label}.errors[${index}]`));
  plainObject(item.provenance, `${label}.provenance`);
  assertPublishableProvenance(item.provenance, `${label}.provenance`);
  requireArray(item.files, `${label}.files`).forEach((file, index) => validateEvidenceFile(file, `${label}.files[${index}]`));
  return { ok, errors };
}

/** Validate `run.json` structure, version, provenance, and verdict invariants at the persisted boundary. */
export function validateRunRecord(raw: unknown): RunRecord {
  const item = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
  if (!item || item.format !== runRecordFormat || !Array.isArray(item.tests)) {
    throw new Error("Expected a Journey Mesh run record (run.json).");
  }
  if (item.version !== runRecordVersion) {
    throw new Error(
      `Unsupported Journey Mesh run record version ${String(item.version)} (expected version ${runRecordVersion}). Records written by other versions must be regenerated by running the suite again.`
    );
  }
  assertJsonValue(item, "run.json");
  knownFields(item, ["format", "version", "label", "target", "ok", "startedAt", "finishedAt", "errors", "provenance", "files", "tests"], "run.json");
  const { ok, errors } = validateRunSummary(item, "run.json");
  const tests = validateTestEntries(item.tests, "run.json.tests");
  if (ok && (errors.length > 0 || tests.some((entry) => !entry.ok))) {
    throw new Error("run.json ok cannot be true when suite errors or failing tests exist");
  }
  return item as unknown as RunRecord;
}

/** Validate a persisted `TestRecord` including cross-references and the single `testPassed` verdict rule. */
export function validateTestRecord(raw: unknown, expectedId?: string): TestRecord {
  const item = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
  const idLabel = expectedId ?? (typeof item?.id === "string" ? item.id : "unknown");
  if (!item || item.format !== testRecordFormat || (expectedId !== undefined && item.id !== expectedId)) {
    throw new Error(`Invalid test record for ${idLabel}`);
  }
  if (item.version !== runRecordVersion) {
    throw new Error(
      `Unsupported test record version ${String(item.version)} for ${idLabel} (expected version ${runRecordVersion}).`
    );
  }
  assertJsonValue(item, `test record ${idLabel}`);
  knownFields(item, ["format", "version", "id", "ok", "segments", "views", "plan", "result", "observers", "observerErrors", "files"], `test record ${idLabel}`);
  nonemptyString(item.id, `test record ${idLabel}.id`);
  const ok = requireBoolean(item.ok, `test record ${idLabel}.ok`);
  const views = validateViews(item.views, `test record ${idLabel}.views`);
  validateSegments(item.segments, views, `test record ${idLabel}.segments`);
  const { plan, operationIds } = validatePlan(item.plan, `test record ${idLabel}.plan`);
  const { result, executionsById } = validateResult(item.result, plan.id, operationIds, `test record ${idLabel}.result`);
  const seenObservers = new Set<string>();
  const observers = requireArray(item.observers, `test record ${idLabel}.observers`).map((output, index) =>
    validateObserverOutput(output, result.runId, executionsById, operationIds, seenObservers, `test record ${idLabel}.observers[${index}]`)
  );
  const observerErrors = requireArray(item.observerErrors, `test record ${idLabel}.observerErrors`).map((error, index) =>
    validatePersistedError(error, `test record ${idLabel}.observerErrors[${index}]`)
  );
  requireArray(item.files, `test record ${idLabel}.files`).forEach((file, index) => validateEvidenceFile(file, `test record ${idLabel}.files[${index}]`));
  if (ok !== testPassed({ result, observers, observerErrors })) {
    throw new Error(`Test record ${idLabel} stored ok (${String(ok)}) contradicts testPassed()`);
  }
  return item as unknown as TestRecord;
}

/** Validate an in-memory `SuiteRun` before persisting it to disk. */
export function validateSuiteRun(raw: unknown): SuiteRun {
  const item = plainObject(raw, "SuiteRun");
  assertJsonValue(item, "SuiteRun");
  knownFields(item, ["label", "target", "ok", "startedAt", "finishedAt", "errors", "provenance", "files", "tests"], "SuiteRun");
  const { ok, errors } = validateRunSummary(item, "SuiteRun");
  const rawTests = requireArray(item.tests, "SuiteRun.tests");
  const seenIds = new Set<string>();
  const tests: TestRecord[] = [];
  for (const entry of rawTests) {
    const test = validateTestRecord(entry);
    if (seenIds.has(test.id)) throw new Error(`Duplicate test record ${test.id} in SuiteRun`);
    seenIds.add(test.id);
    tests.push(test);
  }
  if (ok && (errors.length > 0 || tests.some((test) => !test.ok))) {
    throw new Error("SuiteRun ok cannot be true when suite errors or failing tests exist");
  }
  return item as unknown as SuiteRun;
}
