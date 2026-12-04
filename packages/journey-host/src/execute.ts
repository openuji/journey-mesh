import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { nonemptyString, oneOf, plainObject, sourceIdentity } from "@openuji/journey-plugin";
import { releaseService, startService, startServices } from "./services.js";
import type { ServiceOutputRef } from "./config/schema.js";
import { immutableSnapshot, type JourneyObserverOutput } from "@openuji/journey-core";
import type { JourneyArtifactStore, JourneyObserverComponent } from "@openuji/journey-plugin";
import { assertPublishableProvenance, runRecordVersion, sanitizeSuiteRun, serviceFilesPrefix, testFilesPrefix, testPassed, testRecordFormat, type SuiteRun, type TestRecord } from "@openuji/journey-run-record";
import { publishRun, type RunWorkspace } from "@openuji/journey-run-record/node";
import { createObserverQuarantine, defaultObserverTimeoutMs, errorToJourneyRunError, runJourney, withDeadline, withResourceScope, type JourneyDiagnosticDelivery, type JourneyProgressSink, type JourneyRunError, type LateCompensationFailure, type ObserverQuarantine, type RunResult } from "@openuji/journey-runner";
import type { AssembledTest, PreparedTest } from "./assemble.js";
import type { LoadedService } from "./services.js";
import type { LoadedSuiteConfig } from "./config/load.js";
import type { LoadedPlugin } from "./plugins/loader.js";
import { runtimeObservers } from "./runtime-observers.js";
import type { SuiteDiscovery } from "./discovery.js";

/** A suite ready to run: every selected test passed preflight and no resource has been allocated. */
export type PreparedSuite = Readonly<{
  label?: string;
  target?: ServiceOutputRef;
  outputDir: string;
  tests: readonly PreparedTest[];
  /** Services the selected tests need, dependencies first. */
  services: readonly LoadedService[];
  runtimeObservers?: readonly LoadedPlugin<"runtime-observer">[];
  loaded: LoadedSuiteConfig;
  /** Set when the suite was prepared as a discovery run; its executors run in discovery mode. */
  discovery?: SuiteDiscovery;
}>;
export type ExecuteOptions = {
  signal?: AbortSignal;
  progress?: readonly JourneyProgressSink[];
  outputDir?: string;
  onCleanupError?: (error: unknown) => void;
};

export type CollectObserverOutputsOptions = Readonly<{
  timeoutMs?: number;
  /** The run's quarantine: an abandoned observer's output is read only once its abandoned calls settle. */
  quarantine?: ObserverQuarantine;
}>;

const parseMeasurementStatus = oneOf(["available", "partial", "unavailable", "not-applicable"] as const, "measurement.status");

function validateMeasurement(metric: JourneyObserverOutput["measurements"][number], keys: Set<string>, result: RunResult): void {
  const item = plainObject(metric, "measurement");
  const id = nonemptyString(item.id, "measurement.id");
  nonemptyString(item.label, "measurement.label");
  nonemptyString(item.method, "measurement.method");
  nonemptyString(item.unit, "measurement.unit");
  nonemptyString(item.aggregation, "measurement.aggregation");
  parseMeasurementStatus(item.status);
  const scope = plainObject(item.scope, `measurement ${id}.scope`);
  const executionId = nonemptyString(scope.executionId, `measurement ${id}.scope.executionId`);
  const inputModeId = nonemptyString(scope.inputModeId, `measurement ${id}.scope.inputModeId`);
  if (!Array.isArray(scope.operationIds) || scope.operationIds.some((op) => typeof op !== "string" || !op.trim())) {
    throw new Error(`Measurement ${id} scope.operationIds must be nonempty strings`);
  }
  const key = JSON.stringify([id, executionId]);
  if (keys.has(key)) throw new Error(`Duplicate measurement ${id}`);
  keys.add(key);
  const matched = scope.runId === result.runId
    && result.executions.some((execution) => execution.executionId === executionId && execution.inputModeId === inputModeId);
  if (!matched) throw new Error(`Measurement ${id} does not match the execution`);
  const value = item.value;
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Measurements must be finite");
  if (value !== null && typeof value !== "boolean" && typeof value !== "string" && typeof value !== "number") {
    throw new Error("Measurements must be finite numbers, booleans, strings, or null");
  }
}

function validateObserverErrorEntry(error: unknown, observerId: string): void {
  const entry = plainObject(error, `observer ${observerId} error`);
  if (typeof entry.name !== "string" || typeof entry.message !== "string") {
    throw new Error("Invalid observer error entry");
  }
}

function hasObserverOutputShape(value: unknown): value is JourneyObserverOutput {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return typeof item.id === "string" && item.id.trim().length > 0
    && typeof item.kind === "string" && item.kind.trim().length > 0
    && Array.isArray(item.measurements) && Array.isArray(item.errors);
}

function validateObserverOutput(output: JourneyObserverOutput, seenIds: ReadonlySet<string>, result: RunResult): JourneyObserverOutput {
  if (!hasObserverOutputShape(output)) throw new Error("Invalid observer output");
  if (seenIds.has(output.id)) throw new Error(`Duplicate observer output ${output.id}`);
  const keys = new Set<string>();
  for (const metric of output.measurements) validateMeasurement(metric, keys, result);
  for (const error of output.errors) validateObserverErrorEntry(error, output.id);
  return immutableSnapshot({ id: output.id, kind: output.kind, measurements: output.measurements, evidence: output.evidence, errors: output.errors });
}

/**
 * Ask every observer for its output under a bounded per-observer deadline and check it against the run.
 * Only the contract fields are kept. An invalid, failing, or timed-out output is an observer error of
 * the test; it never changes the execution result or blocks subsequent observers. A quarantined
 * observer is asked only after its abandoned invocations settle within the same deadline; otherwise
 * its output is withheld.
 */
export async function collectObserverOutputs(
  observers: readonly JourneyObserverComponent[],
  result: RunResult,
  options: CollectObserverOutputsOptions = {}
): Promise<{ outputs: JourneyObserverOutput[]; errors: JourneyRunError[] }> {
  const timeoutMs = options.timeoutMs ?? defaultObserverTimeoutMs;
  const outputs: JourneyObserverOutput[] = [];
  const seenIds = new Set<string>();
  const errors: JourneyRunError[] = [];
  const quarantine = options.quarantine;
  for (const [index, component] of observers.entries()) {
    const abandoned = quarantine?.has(component.observer);
    const label = `Observer[${index}] output${abandoned ? " (awaiting its abandoned invocation)" : ""}`;
    try {
      const raw = await withDeadline(async (signal) => {
        await quarantine?.settled(component.observer);
        signal?.throwIfAborted();
        return component.output({ result });
      }, { label, timeoutMs });
      const validated = validateObserverOutput(raw, seenIds, result);
      seenIds.add(validated.id);
      outputs.push(validated);
    } catch (error) { errors.push(errorToJourneyRunError(error)); }
  }
  return { outputs, errors };
}

/** The journeys of a test and the model snapshot of each, recorded so consumers need no model or source files. */
function journeySegments(test: AssembledTest): Pick<TestRecord, "segments" | "views"> {
  return {
    views: Object.fromEntries(test.compiled.views),
    segments: [...test.compiled.segments.values()].map((segment) => ({
      id: segment.id, journeyId: segment.journeyId, executor: segment.executor, ...(test.compiled.views.has(segment.source) ? { view: segment.source } : {})
    }))
  };
}

type TestDeadlines = Readonly<{ observerTimeoutMs: number; cleanupTimeoutMs: number }>;
type LateCompensationHandler = (failure: LateCompensationFailure) => void;

async function executeTest(
  test: AssembledTest,
  deadlines: TestDeadlines,
  options: ExecuteOptions,
  diagnosticDelivery: JourneyDiagnosticDelivery,
  onLateCompensationError: LateCompensationHandler
): Promise<TestRecord> {
  // The test's observer instances live for its run and its output collection, and so does their quarantine.
  const quarantine = createObserverQuarantine();
  const result = await runJourney({
    plan: test.plan, executor: test.executor, inputModes: test.inputModes, environment: test.environment,
    signal: options.signal, progress: options.progress, diagnosticDelivery,
    executionTimeoutMs: test.timeoutMs, executionTimeoutLabel: `Test ${test.id}`,
    observerTimeoutMs: deadlines.observerTimeoutMs, cleanupTimeoutMs: deadlines.cleanupTimeoutMs,
    observerQuarantine: quarantine, onLateCompensationError
  });
  const { outputs, errors } = await collectObserverOutputs(test.observers, result, { timeoutMs: deadlines.observerTimeoutMs, quarantine });
  const verdict = { result, observers: outputs, observerErrors: [...(result.observerErrors ?? []), ...errors] };
  return immutableSnapshot({ format: testRecordFormat, version: runRecordVersion, id: test.id, ok: testPassed(verdict), ...journeySegments(test),
    plan: test.plan, ...verdict, files: test.artifacts.files });
}

async function executeTests(
  runtimeTests: readonly AssembledTest[],
  deadlines: TestDeadlines,
  options: ExecuteOptions,
  diagnosticDelivery: JourneyDiagnosticDelivery,
  onLateCompensationError: LateCompensationHandler
) {
  const tests: TestRecord[] = [];
  const errors: JourneyRunError[] = [];
  try {
    for (const test of runtimeTests) {
      if (options.signal?.aborted) break;
      const record = await executeTest(test, deadlines, options, diagnosticDelivery, onLateCompensationError);
      tests.push(record);
      if (record.result.resourceDisposition.kind === "unknown") {
        errors.push(Object.freeze({ name: "CleanupQuarantineError",
          message: `Suite stopped after test ${test.id}: resource disposal is unknown; shared resources cannot be reused` }));
        break;
      }
    }
  } catch (error) { errors.push(errorToJourneyRunError(error)); }
  return { tests, errors };
}

async function runSuiteInWorkspace(
  prepared: PreparedSuite,
  workDir: string,
  workspace: RunWorkspace,
  outputDir: string,
  options: ExecuteOptions,
  onLateCompensationError: LateCompensationHandler
): Promise<SuiteRun> {
  const startedAt = new Date().toISOString();
  const redactPaths = [dirname(prepared.loaded.path), workDir, resolve(outputDir), homedir(), tmpdir()];
  const sanitizeOptions = { redactPaths };
  const tests: TestRecord[] = [];
  const errors: JourneyRunError[] = [];
  const attempts: JourneyArtifactStore[] = [];
  const provenance = new Map<string, unknown>();
  const observation = runtimeObservers(prepared.loaded, prepared.runtimeObservers ?? [], workspace.sealableEvidenceStore);
  const publisher = (key: string) => observation.observable.publisher(`services.${key}`);
  const runtimeTests: AssembledTest[] = [];
  let target: SuiteRun["target"];
  const deadlines: TestDeadlines = {
    observerTimeoutMs: prepared.loaded.config.observerTimeoutMs,
    cleanupTimeoutMs: prepared.loaded.config.cleanupTimeoutMs
  };

  // One scope holds the suite's services around every test and releases them in reverse, each in its own window.
  const { disposition } = await withResourceScope({
    signal: options.signal, cleanupTimeoutMs: deadlines.cleanupTimeoutMs,
    diagnosticDelivery: observation.observable, onLateCompensationError
  }, async (resources) => {
    try {
      await observation.start();
      const values = await startServices(resources, prepared.services, {
        start(entry, inputs) {
          const artifacts = workspace.evidenceStore(serviceFilesPrefix(entry.key));
          attempts.push(artifacts);
          return startService(entry, prepared.loaded, inputs, workDir, options.signal, artifacts, publisher(entry.key));
        },
        release: (service) => releaseService(service, publisher(service.key)),
        started(service) {
          if (service.lease.provenance !== undefined) {
            provenance.set(service.key, assertPublishableProvenance(service.lease.provenance, `services.${service.key}.provenance`, sanitizeOptions));
          }
        }
      });
      if (prepared.target) target = sourceIdentity(values[prepared.target.service]?.[prepared.target.output]);
      for (const test of prepared.tests) {
        runtimeTests.push(await test.assemble({
          values, artifacts: workspace.evidenceStore(testFilesPrefix(test.id)), observations: observation.observable
        }));
      }
    } catch (error) {
      errors.push(errorToJourneyRunError(error));
      return;
    }
    const completed = await executeTests(runtimeTests, deadlines, options, observation.observable, onLateCompensationError);
    tests.push(...completed.tests);
    errors.push(...completed.errors);
  });
  if (disposition.kind === "unknown") errors.push(...disposition.errors);
  try { await observation.close(); } catch (error) { errors.push(errorToJourneyRunError(error)); }

  await workspace.seal();
  const artifactsByTest = new Map(runtimeTests.map((test) => [test.id, test.artifacts]));
  const finalizedTests = tests.map((test) => immutableSnapshot({ ...test, files: artifactsByTest.get(test.id)!.files }));

  // Service stores live below the private workspace, so their hrefs are already run-relative.
  const files = [...attempts.flatMap((artifacts) => artifacts.files), ...observation.files];
  if (options.signal?.aborted) errors.push(errorToJourneyRunError(options.signal.reason ?? new Error("Suite cancelled")));
  const ok = !errors.length && !options.signal?.aborted && tests.length === prepared.tests.length && tests.every((test) => test.ok);
  return sanitizeSuiteRun({
    ...(prepared.label ? { label: prepared.label } : {}), ...(target ? { target } : {}), ok,
    startedAt, finishedAt: new Date().toISOString(), errors, provenance: Object.fromEntries(provenance), files, tests: finalizedTests
  }, sanitizeOptions);
}

function assertOutputExcludesConfig(outputDir: string, configPath: string): void {
  const target = resolve(outputDir);
  const rel = relative(target, resolve(configPath));
  if (rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel))) {
    throw new Error("Publication cannot replace a directory containing the suite configuration");
  }
}

/**
 * Start the services, run every test in order, stop the services (also after failures and
 * cancellation), then publish the run record once. Nothing here derives reports.
 */
export async function executeSuite(prepared: PreparedSuite, options: ExecuteOptions = {}): Promise<SuiteRun> {
  const outputDir = options.outputDir ?? prepared.outputDir;
  assertOutputExcludesConfig(outputDir, prepared.loaded.path);
  const onCleanupError = options.onCleanupError ?? ((error: unknown) => {
    console.warn(`Warning: temporary run workspace cleanup: ${error instanceof Error ? error.message : String(error)}`);
  });
  const onLateCompensationError: LateCompensationHandler = (failure) => {
    onCleanupError(new Error(`Late compensation failed for ${failure.label}: ${failure.error.message}`));
  };
  return publishRun(outputDir, (workDir, workspace) => runSuiteInWorkspace(prepared, workDir, workspace, outputDir, options, onLateCompensationError), { onCleanupError, sealTimeoutMs: prepared.loaded.config.cleanupTimeoutMs });
}
