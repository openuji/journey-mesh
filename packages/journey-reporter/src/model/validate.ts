import { assertJsonValue } from "@openuji/journey-core";
import { knownFields, nonemptyString, oneOf, optionalNonemptyString, plainObject, safeInteger, sourceIdentity } from "@openuji/journey-plugin";
import { validateHref } from "@openuji/journey-run-record";
import {
  reportModelFormat,
  testModelFormat,
  type ComparisonModel,
  type ReportModel,
  type TestModel
} from "./types.js";

const parseReportKind = oneOf(["suite", "comparison"] as const, "report.kind");
const parseOutcome = oneOf(["passed", "failed", "not-executed", "not-applicable"] as const, "outcome");
const parseStepOutcome = oneOf(["passed", "failed", "not-executed"] as const, "step.outcome");
const parseFailureSource = oneOf(["execution", "observer"] as const, "failure.source");
const parseMeasurementStatus = oneOf(["available", "partial", "unavailable", "not-applicable"] as const, "measurement.status");
const parseDifferenceStatus = oneOf(["available", "missing", "partial", "incompatible"] as const, "difference.status");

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

function requireStringArray(value: unknown, label: string): void {
  requireArray(value, label).forEach((entry, index) => requireString(entry, `${label}[${index}]`));
}

function validateModelError(raw: unknown, label: string): void {
  const item = plainObject(raw, label);
  knownFields(item, ["name", "message"], label);
  requireString(item.name, `${label}.name`);
  requireString(item.message, `${label}.message`);
}

function validateReportError(raw: unknown, label: string): void {
  const item = plainObject(raw, label);
  knownFields(item, ["name", "message", "test"], label);
  requireString(item.name, `${label}.name`);
  requireString(item.message, `${label}.message`);
  optionalNonemptyString(item.test, `${label}.test`);
}

function validateFileRef(raw: unknown, label: string): void {
  const item = plainObject(raw, label);
  knownFields(item, ["href", "name", "contentType", "format", "scope"], label);
  validateHref(nonemptyString(item.href, `${label}.href`));
  nonemptyString(item.name, `${label}.name`);
  nonemptyString(item.contentType, `${label}.contentType`);
  optionalNonemptyString(item.format, `${label}.format`);
  if (item.scope !== undefined) {
    const scope = plainObject(item.scope, `${label}.scope`);
    knownFields(scope, ["runId", "executionId", "inputModeId", "operationId"], `${label}.scope`);
    nonemptyString(scope.runId, `${label}.scope.runId`);
    nonemptyString(scope.executionId, `${label}.scope.executionId`);
    nonemptyString(scope.inputModeId, `${label}.scope.inputModeId`);
    optionalNonemptyString(scope.operationId, `${label}.scope.operationId`);
  }
}

function validateMeasurement(raw: unknown, label: string): void {
  const item = plainObject(raw, label);
  knownFields(item, ["id", "label", "method", "unit", "aggregation", "scope", "status", "value", "reason"], label);
  nonemptyString(item.id, `${label}.id`);
  nonemptyString(item.label, `${label}.label`);
  nonemptyString(item.method, `${label}.method`);
  nonemptyString(item.unit, `${label}.unit`);
  nonemptyString(item.aggregation, `${label}.aggregation`);
  parseMeasurementStatus(item.status);
  const value = item.value;
  if (value !== null && typeof value !== "boolean" && typeof value !== "string" && (typeof value !== "number" || !Number.isFinite(value))) {
    throw new Error(`${label}.value must be a finite number, boolean, string, or null`);
  }
  if (item.reason !== undefined) requireString(item.reason, `${label}.reason`);
  const scope = plainObject(item.scope, `${label}.scope`);
  knownFields(scope, ["runId", "executionId", "inputModeId", "operationIds"], `${label}.scope`);
  nonemptyString(scope.runId, `${label}.scope.runId`);
  nonemptyString(scope.executionId, `${label}.scope.executionId`);
  nonemptyString(scope.inputModeId, `${label}.scope.inputModeId`);
  requireStringArray(scope.operationIds, `${label}.scope.operationIds`);
}

function validateComparisonSubject(raw: unknown, label: string): void {
  const item = plainObject(raw, label);
  knownFields(item, ["label", "ok", "errors", "directory"], label);
  if (item.label !== undefined) requireString(item.label, `${label}.label`);
  requireBoolean(item.ok, `${label}.ok`);
  requireArray(item.errors, `${label}.errors`).forEach((error, index) => validateModelError(error, `${label}.errors[${index}]`));
  if (item.directory !== null) validateHref(nonemptyString(item.directory, `${label}.directory`));
}

function validateDifference(raw: unknown, label: string): void {
  const item = plainObject(raw, label);
  knownFields(item, ["pairing", "observer", "metric", "label", "unit", "status", "baseline", "candidate", "delta", "changed", "reason"], label);
  nonemptyString(item.pairing, `${label}.pairing`);
  nonemptyString(item.observer, `${label}.observer`);
  nonemptyString(item.metric, `${label}.metric`);
  requireString(item.label, `${label}.label`);
  requireString(item.unit, `${label}.unit`);
  parseDifferenceStatus(item.status);
  if (item.baseline !== null) validateMeasurement(item.baseline, `${label}.baseline`);
  if (item.candidate !== null) validateMeasurement(item.candidate, `${label}.candidate`);
  if (item.delta !== null && (typeof item.delta !== "number" || !Number.isFinite(item.delta))) {
    throw new Error(`${label}.delta must be a finite number or null`);
  }
  if (item.changed !== null && typeof item.changed !== "boolean") {
    throw new Error(`${label}.changed must be a boolean or null`);
  }
  if (item.reason !== undefined) requireString(item.reason, `${label}.reason`);
}

function validateComparison(raw: unknown, label: string): ComparisonModel {
  const item = plainObject(raw, label);
  knownFields(item, ["title", "pairings", "differences", "subjects"], label);
  requireString(item.title, `${label}.title`);
  const seenPairings = new Set<string>();
  for (const [index, entry] of requireArray(item.pairings, `${label}.pairings`).entries()) {
    const pLabel = `${label}.pairings[${index}]`;
    const pairing = plainObject(entry, pLabel);
    knownFields(pairing, ["id", "baseline", "candidate"], pLabel);
    const id = nonemptyString(pairing.id, `${pLabel}.id`);
    if (seenPairings.has(id)) throw new Error(`Duplicate pairing ${id} in ${label}`);
    seenPairings.add(id);
    for (const side of ["baseline", "candidate"] as const) {
      const ref = plainObject(pairing[side], `${pLabel}.${side}`);
      knownFields(ref, ["test", "inputMode"], `${pLabel}.${side}`);
      requireString(ref.test, `${pLabel}.${side}.test`);
      requireString(ref.inputMode, `${pLabel}.${side}.inputMode`);
    }
  }
  requireArray(item.differences, `${label}.differences`).forEach((diff, index) => validateDifference(diff, `${label}.differences[${index}]`));
  const subjects = plainObject(item.subjects, `${label}.subjects`);
  knownFields(subjects, ["baseline", "candidate"], `${label}.subjects`);
  validateComparisonSubject(subjects.baseline, `${label}.subjects.baseline`);
  validateComparisonSubject(subjects.candidate, `${label}.subjects.candidate`);
  return item as unknown as ComparisonModel;
}

function validateTestSummary(raw: unknown, seenIds: Set<string>, label: string): void {
  const item = plainObject(raw, label);
  knownFields(item, ["id", "ok", "href", "metricKinds", "inputModes"], label);
  const id = nonemptyString(item.id, `${label}.id`);
  if (seenIds.has(id)) throw new Error(`Duplicate test summary ${id}`);
  seenIds.add(id);
  requireBoolean(item.ok, `${label}.ok`);
  validateHref(nonemptyString(item.href, `${label}.href`));
  requireStringArray(item.metricKinds, `${label}.metricKinds`);
  for (const [index, modeEntry] of requireArray(item.inputModes, `${label}.inputModes`).entries()) {
    const mLabel = `${label}.inputModes[${index}]`;
    const mode = plainObject(modeEntry, mLabel);
    knownFields(mode, ["id", "outcome", "steps", "failedSteps"], mLabel);
    nonemptyString(mode.id, `${mLabel}.id`);
    parseOutcome(mode.outcome);
    safeInteger(mode.steps, `${mLabel}.steps`, 0);
    safeInteger(mode.failedSteps, `${mLabel}.failedSteps`, 0);
  }
}

function validateOptionalStringField(record: Record<string, unknown>, key: string, label: string): void {
  if (record[key] !== undefined) requireString(record[key], `${label}.${key}`);
}

function validateReportMetadata(item: Record<string, unknown>): void {
  nonemptyString(item.generatedAt, "report.generatedAt");
  validateOptionalStringField(item, "label", "report");
  if (item.target !== undefined) sourceIdentity(item.target);
  requireBoolean(item.ok, "report.ok");
  validateOptionalStringField(item, "startedAt", "report");
  validateOptionalStringField(item, "finishedAt", "report");
  if (item.provenance !== undefined) plainObject(item.provenance, "report.provenance");
}

/** Validate `report/report.json` structure and invariants at the production load boundary. */
export function validateReportModel(raw: unknown): ReportModel {
  const item = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
  if (!item || item.format !== reportModelFormat || item.version !== 1) {
    throw new Error("Expected a Journey Mesh report model (report/report.json, version 1). Build it with `journey-mesh report <run>`.");
  }
  assertJsonValue(item, "report/report.json");
  knownFields(item, ["format", "version", "kind", "generatedAt", "label", "target", "ok", "startedAt", "finishedAt", "provenance", "runErrors", "errors", "files", "tests", "comparison"], "report/report.json");
  const kind = parseReportKind(item.kind);
  validateReportMetadata(item);
  requireArray(item.runErrors, "report.runErrors").forEach((error, index) => validateModelError(error, `report.runErrors[${index}]`));
  requireArray(item.errors, "report.errors").forEach((error, index) => validateReportError(error, `report.errors[${index}]`));
  requireArray(item.files, "report.files").forEach((file, index) => validateFileRef(file, `report.files[${index}]`));
  const seenTests = new Set<string>();
  requireArray(item.tests, "report.tests").forEach((summary, index) => validateTestSummary(summary, seenTests, `report.tests[${index}]`));
  if (kind === "comparison" && item.comparison === undefined) {
    throw new Error("Comparison report model must include comparison data");
  }
  if (item.comparison !== undefined) validateComparison(item.comparison, "report.comparison");
  return item as unknown as ReportModel;
}

function validateNodeMetrics(raw: unknown, label: string): void {
  const item = plainObject(raw, label);
  nonemptyString(item.kind, `${label}.kind`);
}

function validateStepModel(raw: unknown, label: string): void {
  const item = plainObject(raw, label);
  knownFields(item, ["id", "sequence", "kind", "segment", "touchpointId", "label", "phaseId", "excluded", "stateId", "from", "to", "outcome", "error", "metrics", "screenshots", "files"], label);
  nonemptyString(item.id, `${label}.id`);
  safeInteger(item.sequence, `${label}.sequence`, 0);
  nonemptyString(item.kind, `${label}.kind`);
  optionalNonemptyString(item.segment, `${label}.segment`);
  nonemptyString(item.touchpointId, `${label}.touchpointId`);
  requireString(item.label, `${label}.label`);
  optionalNonemptyString(item.phaseId, `${label}.phaseId`);
  requireBoolean(item.excluded, `${label}.excluded`);
  optionalNonemptyString(item.stateId, `${label}.stateId`);
  optionalNonemptyString(item.from, `${label}.from`);
  optionalNonemptyString(item.to, `${label}.to`);
  parseStepOutcome(item.outcome);
  if (item.error !== undefined) requireString(item.error, `${label}.error`);
  if (item.metrics !== undefined) validateNodeMetrics(item.metrics, `${label}.metrics`);
  requireArray(item.screenshots, `${label}.screenshots`).forEach((file, index) => validateFileRef(file, `${label}.screenshots[${index}]`));
  requireArray(item.files, `${label}.files`).forEach((file, index) => validateFileRef(file, `${label}.files[${index}]`));
}

function validateMapStates(raw: unknown, views: Readonly<Record<string, unknown>>, label: string): void {
  const byView = plainObject(raw, label);
  for (const [viewKey, statesRaw] of Object.entries(byView)) {
    if (!Object.hasOwn(views, viewKey)) throw new Error(`${label}.${viewKey} references unknown view ${viewKey}`);
    const states = plainObject(statesRaw, `${label}.${viewKey}`);
    for (const [stateId, stateRaw] of Object.entries(states)) {
      const sLabel = `${label}.${viewKey}.${stateId}`;
      const state = plainObject(stateRaw, sLabel);
      knownFields(state, ["outcome", "error", "metrics", "screenshot"], sLabel);
      parseStepOutcome(state.outcome);
      if (state.error !== undefined) requireString(state.error, `${sLabel}.error`);
      if (state.metrics !== undefined) validateNodeMetrics(state.metrics, `${sLabel}.metrics`);
      if (state.screenshot !== undefined) validateHref(nonemptyString(state.screenshot, `${sLabel}.screenshot`));
    }
  }
}

function validateInputModeModel(raw: unknown, views: Readonly<Record<string, unknown>>, label: string): void {
  const item = plainObject(raw, label);
  knownFields(item, ["id", "executionId", "outcome", "error", "reason", "steps", "mapStates", "measurements", "files"], label);
  nonemptyString(item.id, `${label}.id`);
  optionalNonemptyString(item.executionId, `${label}.executionId`);
  parseOutcome(item.outcome);
  if (item.error !== undefined) validateModelError(item.error, `${label}.error`);
  if (item.reason !== undefined) requireString(item.reason, `${label}.reason`);
  requireArray(item.steps, `${label}.steps`).forEach((step, index) => validateStepModel(step, `${label}.steps[${index}]`));
  validateMapStates(item.mapStates, views, `${label}.mapStates`);
  requireArray(item.measurements, `${label}.measurements`).forEach((metric, index) => validateMeasurement(metric, `${label}.measurements[${index}]`));
  requireArray(item.files, `${label}.files`).forEach((file, index) => validateFileRef(file, `${label}.files[${index}]`));
}

function validateTestViewsAndMaps(item: Record<string, unknown>, label: string): Readonly<Record<string, unknown>> {
  const views = plainObject(item.views, `${label}.views`);
  for (const [key, entry] of Object.entries(views)) {
    const vLabel = `${label}.views.${key}`;
    const view = plainObject(entry, vLabel);
    knownFields(view, ["href", "format"], vLabel);
    validateHref(nonemptyString(view.href, `${vLabel}.href`));
    nonemptyString(view.format, `${vLabel}.format`);
  }
  for (const [index, entry] of requireArray(item.journeys, `${label}.journeys`).entries()) {
    const jLabel = `${label}.journeys[${index}]`;
    const journey = plainObject(entry, jLabel);
    knownFields(journey, ["segmentId", "journeyId", "executor", "view"], jLabel);
    nonemptyString(journey.segmentId, `${jLabel}.segmentId`);
    nonemptyString(journey.journeyId, `${jLabel}.journeyId`);
    nonemptyString(journey.executor, `${jLabel}.executor`);
    const view = optionalNonemptyString(journey.view, `${jLabel}.view`);
    if (view !== undefined && !Object.hasOwn(views, view)) throw new Error(`${jLabel}.view references unknown view ${view}`);
  }
  for (const [index, entry] of requireArray(item.maps, `${label}.maps`).entries()) {
    const mLabel = `${label}.maps[${index}]`;
    const map = plainObject(entry, mLabel);
    knownFields(map, ["view", "segments", "rootStartIds", "touchpoints"], mLabel);
    const view = nonemptyString(map.view, `${mLabel}.view`);
    if (!Object.hasOwn(views, view)) throw new Error(`${mLabel}.view references unknown view ${view}`);
    requireStringArray(map.segments, `${mLabel}.segments`);
    requireStringArray(map.rootStartIds, `${mLabel}.rootStartIds`);
    const touchpoints = plainObject(map.touchpoints, `${mLabel}.touchpoints`);
    for (const [tp, executors] of Object.entries(touchpoints)) requireStringArray(executors, `${mLabel}.touchpoints.${tp}`);
  }
  return views;
}

function validateTestFailures(raw: unknown, label: string): void {
  for (const [index, entry] of requireArray(raw, label).entries()) {
    const fLabel = `${label}[${index}]`;
    const failure = plainObject(entry, fLabel);
    knownFields(failure, ["name", "message", "source"], fLabel);
    requireString(failure.name, `${fLabel}.name`);
    requireString(failure.message, `${fLabel}.message`);
    parseFailureSource(failure.source);
  }
}

function validateDataRefs(raw: unknown, label: string): void {
  for (const [index, entry] of requireArray(raw, label).entries()) {
    const dLabel = `${label}[${index}]`;
    const ref = plainObject(entry, dLabel);
    knownFields(ref, ["href", "name", "format", "label", "observer"], dLabel);
    validateHref(nonemptyString(ref.href, `${dLabel}.href`));
    nonemptyString(ref.name, `${dLabel}.name`);
    nonemptyString(ref.format, `${dLabel}.format`);
    validateOptionalStringField(ref, "label", dLabel);
    nonemptyString(ref.observer, `${dLabel}.observer`);
  }
}

/** Validate a `report/tests/<id>.json` test model at the production load boundary. */
export function validateTestModel(raw: unknown, expectedId?: string): TestModel {
  const item = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
  const idLabel = expectedId ?? (typeof item?.id === "string" ? item.id : "unknown");
  if (!item || item.format !== testModelFormat || item.version !== 1 || (expectedId !== undefined && item.id !== expectedId)) {
    throw new Error(`Invalid test model for ${idLabel}`);
  }
  const label = `test model ${idLabel}`;
  assertJsonValue(item, label);
  knownFields(item, ["format", "version", "id", "ok", "failures", "excludedPhaseIds", "views", "journeys", "maps", "mapErrors", "data", "files", "inputModes"], label);
  nonemptyString(item.id, `${label}.id`);
  requireBoolean(item.ok, `${label}.ok`);
  validateTestFailures(item.failures, `${label}.failures`);
  requireStringArray(item.excludedPhaseIds, `${label}.excludedPhaseIds`);
  const views = validateTestViewsAndMaps(item, label);
  requireStringArray(item.mapErrors, `${label}.mapErrors`);
  validateDataRefs(item.data, `${label}.data`);
  requireArray(item.files, `${label}.files`).forEach((file, index) => validateFileRef(file, `${label}.files[${index}]`));
  requireArray(item.inputModes, `${label}.inputModes`).forEach((mode, index) => validateInputModeModel(mode, views, `${label}.inputModes[${index}]`));
  return item as unknown as TestModel;
}
