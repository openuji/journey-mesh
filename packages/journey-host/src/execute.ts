import { isAbsolute, relative, resolve, sep } from "node:path";
import { sourceIdentity } from "@openuji/journey-plugin";
import { ServiceUsage, startServices } from "./services.js";
import type { ServiceOutputRef } from "./config/schema.js";
import { immutableSnapshot, type JourneyCheckResult, type JourneyObserverOutput } from "@openuji/journey-core";
import type { JourneyArtifactStore, JourneyObserverComponent } from "@openuji/journey-plugin";
import { runRecordVersion, sanitizeSuiteRun, serviceFilesPrefix, suitePassed, testFilesPrefix, testPassed, testRecordFormat, type SuiteRun, type TestRecord } from "@openuji/journey-run-record";
import { publishRun, type RunWorkspace } from "@openuji/journey-run-record/node";
import { createObserverQuarantine, defaultObserverTimeoutMs, errorToJourneyRunError, runJourney, withDeadline, withResourceScope, type JourneyDiagnosticDelivery, type JourneyProgressSink, type JourneyRunError, type LateCompensationFailure, type ObserverQuarantine, type RunResult } from "@openuji/journey-runner";
import type { AssembledTest, PreparedTest } from "./assemble.js";
import type { LoadedService } from "./services.js";
import type { LoadedSuiteConfig } from "./config/load.js";
import type { LoadedPlugin } from "./plugins/loader.js";
import { runtimeObservers } from "./runtime-observers.js";

/** What preflight prepared: every selected test passed preflight and no resource has been allocated. Internal to the host. */
export type SuiteRecipe = Readonly<{
  label?: string;
  target?: ServiceOutputRef;
  outputDir: string;
  tests: readonly PreparedTest[];
  /** Services the selected tests need, dependencies first. */
  services: readonly LoadedService[];
  runtimeObservers?: readonly LoadedPlugin<"runtime-observer">[];
  loaded: LoadedSuiteConfig;
}>;

class PreparedSuiteHandle {
  declare private readonly prepared: void;
  constructor(readonly outputDir: string) { Object.freeze(this); }
}

/** A suite ready to run, as `prepareSuite` returns it; `executeSuite` may run it more than once. */
export type PreparedSuite = PreparedSuiteHandle;

const recipes = new WeakMap<PreparedSuite, SuiteRecipe>();

/** The handle callers receive for a prepared recipe. */
export function preparedSuite(recipe: SuiteRecipe): PreparedSuite {
  const handle = new PreparedSuiteHandle(recipe.outputDir);
  recipes.set(handle, recipe);
  return handle;
}

/** The recipe behind a handle from `prepareSuite`. */
export function suiteRecipe(prepared: PreparedSuite): SuiteRecipe {
  const recipe = recipes.get(prepared);
  if (!recipe) throw new Error("A prepared suite must come from prepareSuite");
  return recipe;
}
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
  /** Assigned plan check IDs per observer index; when provided, observers may report only their assigned checks. */
  assignedChecks?: ReadonlyMap<number, ReadonlySet<string>>;
}>;

function validateMeasurement(metric: JourneyObserverOutput["measurements"][number], keys: Set<string>, result: RunResult): void {
  const key = JSON.stringify([metric.id, metric.scope.executionId]);
  if (keys.has(key)) throw new Error(`Duplicate measurement ${metric.id}`);
  keys.add(key);
  const matched = metric.scope.runId === result.runId
    && result.executions.some((execution) => execution.executionId === metric.scope.executionId && execution.inputModeId === metric.scope.inputModeId);
  if (!matched) throw new Error(`Measurement ${metric.id} does not match the execution`);
  if (typeof metric.value === "number" && !Number.isFinite(metric.value)) throw new Error("Measurements must be finite");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isCheckStatus(value: unknown): value is JourneyCheckResult["status"] {
  return value === "passed" || value === "failed";
}

function parseCheckResult(raw: unknown, outputId: string): JourneyCheckResult {
  if (!isRecord(raw)) throw new Error(`Observer ${outputId} returned invalid check result`);
  const { checkId, executionId, status, message } = raw;
  if (!nonEmptyString(checkId) || !nonEmptyString(executionId)) {
    throw new Error(`Observer ${outputId} check result must have nonempty checkId and executionId`);
  }
  if (!isCheckStatus(status)) throw new Error(`Observer ${outputId} check ${checkId} has invalid status`);
  if (message !== undefined && typeof message !== "string") {
    throw new Error(`Observer ${outputId} check ${checkId} message must be a string`);
  }
  return message === undefined ? { checkId, executionId, status } : { checkId, executionId, status, message };
}

function validateCheckResult(
  raw: unknown,
  outputId: string,
  keys: Set<string>,
  executions: ReadonlySet<string>,
  allowedChecks: ReadonlySet<string> | undefined
): JourneyCheckResult {
  const item = parseCheckResult(raw, outputId);
  if (!executions.has(item.executionId)) throw new Error(`Check ${item.checkId} does not match any execution`);
  if (allowedChecks !== undefined && !allowedChecks.has(item.checkId)) {
    throw new Error(`Observer ${outputId} reported check ${item.checkId}, which is not assigned to it`);
  }
  const key = JSON.stringify([item.checkId, item.executionId]);
  if (keys.has(key)) throw new Error(`Duplicate check result ${item.checkId} for execution ${item.executionId}`);
  keys.add(key);
  return item;
}

function validateCheckResults(
  rawChecks: unknown,
  outputId: string,
  result: RunResult,
  allowedChecks: ReadonlySet<string> | undefined
): readonly JourneyCheckResult[] | undefined {
  if (rawChecks === undefined) return undefined;
  if (!Array.isArray(rawChecks)) throw new Error(`Observer ${outputId} checks must be an array`);
  const executions = new Set(result.executions.map((execution) => execution.executionId));
  const keys = new Set<string>();
  return rawChecks.map((item) => validateCheckResult(item, outputId, keys, executions, allowedChecks));
}

function validateObserverOutput(
  output: JourneyObserverOutput,
  seenIds: ReadonlySet<string>,
  result: RunResult,
  allowedChecks?: ReadonlySet<string>
): JourneyObserverOutput {
  if (!output || typeof output.id !== "string" || !output.id.trim() || typeof output.kind !== "string" || !Array.isArray(output.measurements) || !Array.isArray(output.errors)) {
    throw new Error("Invalid observer output");
  }
  if (seenIds.has(output.id)) throw new Error(`Duplicate observer output ${output.id}`);
  const keys = new Set<string>();
  for (const metric of output.measurements) validateMeasurement(metric, keys, result);
  const checks = validateCheckResults(output.checks, output.id, result, allowedChecks);
  return immutableSnapshot({
    id: output.id, kind: output.kind, measurements: output.measurements, evidence: output.evidence, errors: output.errors,
    ...(checks !== undefined ? { checks } : {})
  });
}

async function collectObserverOutputsWithIds(
  observers: readonly JourneyObserverComponent[],
  result: RunResult,
  options: CollectObserverOutputsOptions = {}
): Promise<{ outputs: JourneyObserverOutput[]; errors: JourneyRunError[]; outputIds: Map<number, string> }> {
  const timeoutMs = options.timeoutMs ?? defaultObserverTimeoutMs;
  const outputs: JourneyObserverOutput[] = [];
  const seenIds = new Set<string>();
  const errors: JourneyRunError[] = [];
  const outputIds = new Map<number, string>();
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
      const allowedChecks = options.assignedChecks ? (options.assignedChecks.get(index) ?? new Set<string>()) : undefined;
      const validated = validateObserverOutput(raw, seenIds, result, allowedChecks);
      seenIds.add(validated.id);
      outputIds.set(index, validated.id);
      outputs.push(validated);
    } catch (error) { errors.push(errorToJourneyRunError(error)); }
  }
  return { outputs, errors, outputIds };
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
  const { outputs, errors } = await collectObserverOutputsWithIds(observers, result, options);
  return { outputs, errors };
}

/** The journeys of a test and the model snapshot of each, recorded so consumers need no model or source files. */
function journeySegments(test: AssembledTest): Pick<TestRecord, "segments" | "views"> {
  return {
    views: Object.fromEntries(test.compiled.views),
    segments: [...test.compiled.segments.values()].map((segment) => ({
      id: segment.id, journeyId: segment.journeyId, executor: segment.executor, ...(test.compiled.views.has(segment.source) ? { view: segment.source } : {}),
      ...(segment.references ? { references: segment.references } : {})
    }))
  };
}

type TestDeadlines = Readonly<{ observerTimeoutMs: number; cleanupTimeoutMs: number }>;
type LateCompensationHandler = (failure: LateCompensationFailure) => void;

function assignedChecksByObserver(test: AssembledTest): ReadonlyMap<number, ReadonlySet<string>> {
  const byObserver = new Map<number, Set<string>>();
  for (const [checkId, assignment] of test.checkObservers) {
    const set = byObserver.get(assignment.index) ?? new Set<string>();
    set.add(checkId);
    byObserver.set(assignment.index, set);
  }
  return byObserver;
}

function resolveRecordedCheckObservers(
  test: AssembledTest,
  outputIds: ReadonlyMap<number, string>
): Readonly<{ checkObservers?: Readonly<Record<string, string>>; missingErrors: readonly JourneyRunError[] }> {
  const checks = test.plan.checks ?? [];
  if (!checks.length) return { missingErrors: [] };
  const recorded: [string, string][] = [];
  const missingErrors: JourneyRunError[] = [];
  for (const check of checks) {
    const assignment = test.checkObservers.get(check.id);
    const outputId = assignment ? outputIds.get(assignment.index) : undefined;
    if (outputId) {
      recorded.push([check.id, outputId]);
      continue;
    }
    const observer = assignment ? (test.observers[assignment.index]?.observer as { name?: unknown } | undefined) : undefined;
    const name = typeof observer?.name === "string" && observer.name.trim() ? ` (${observer.name})` : "";
    const where = assignment ? `${assignment.label}${name}` : "unassigned observer";
    missingErrors.push(Object.freeze({
      name: "PlanCheckObserverError",
      message: `Plan check ${check.id} (${check.kind}) responsible observer ${where} did not produce a valid output`
    }));
  }
  return { ...(recorded.length ? { checkObservers: Object.fromEntries(recorded) } : {}), missingErrors };
}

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
  const assignedChecks = assignedChecksByObserver(test);
  const { outputs, errors, outputIds } = await collectObserverOutputsWithIds(test.observers, result, {
    timeoutMs: deadlines.observerTimeoutMs, quarantine, assignedChecks
  });
  const { checkObservers, missingErrors } = resolveRecordedCheckObservers(test, outputIds);
  const verdict = {
    plan: test.plan,
    ...(checkObservers ? { checkObservers } : {}),
    result, observers: outputs,
    observerErrors: [...(result.observerErrors ?? []), ...errors, ...missingErrors]
  };
  return immutableSnapshot({ format: testRecordFormat, version: runRecordVersion, id: test.id, ok: testPassed(verdict), ...journeySegments(test),
    ...verdict, files: [] });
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
  prepared: SuiteRecipe,
  workspace: RunWorkspace,
  options: ExecuteOptions,
  onLateCompensationError: LateCompensationHandler
): Promise<SuiteRun> {
  const startedAt = new Date().toISOString();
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
  const suite = await withResourceScope({
    signal: options.signal, cleanupTimeoutMs: deadlines.cleanupTimeoutMs,
    diagnosticDelivery: observation.observable, onLateCompensationError
  }, async (resources) => {
    try {
      await observation.start();
      const usage = new ServiceUsage(prepared.loaded.config.services);
      const values = await startServices(resources, prepared.services, {
        loaded: prepared.loaded, signal: options.signal, publisher, usage,
        store(key) {
          const artifacts = workspace.evidenceStore(serviceFilesPrefix(key));
          attempts.push(artifacts);
          return artifacts;
        },
        bound(key, binding) {
          if (binding.provenance !== undefined) provenance.set(key, immutableSnapshot(binding.provenance));
        }
      });
      if (prepared.target) target = sourceIdentity(values[prepared.target.service]?.[prepared.target.output]);
      for (const test of prepared.tests) {
        runtimeTests.push(await test.assemble({
          values, usage, createStore: (componentPath) => workspace.evidenceStore(`${testFilesPrefix(test.id)}/${componentPath}`), observations: observation.observable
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
  if (suite.kind === "failed") errors.push(errorToJourneyRunError(suite.error));
  if (suite.disposition.kind === "unknown") errors.push(...suite.disposition.errors);
  try { await observation.close(); } catch (error) { errors.push(errorToJourneyRunError(error)); }

  await workspace.seal();
  const filesByTest = new Map(runtimeTests.map((test) => [test.id, test.evidenceFiles()]));
  const finalizedTests = tests.map((test) => immutableSnapshot({ ...test, files: filesByTest.get(test.id)! }));

  // Service stores live below the private workspace, so their hrefs are already run-relative.
  const files = [...attempts.flatMap((artifacts) => artifacts.files), ...observation.files];
  if (options.signal?.aborted) errors.push(errorToJourneyRunError(options.signal.reason ?? new Error("Suite cancelled")));
  const selectedTests = prepared.tests.map((test) => test.id);
  return sanitizeSuiteRun({
    ...(prepared.label ? { label: prepared.label } : {}), ...(target ? { target } : {}),
    ok: suitePassed({ errors, selectedTests, tests }), selectedTests,
    startedAt, finishedAt: new Date().toISOString(), errors, provenance: Object.fromEntries(provenance), files, tests: finalizedTests
  });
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
export async function executeSuite(suite: PreparedSuite, options: ExecuteOptions = {}): Promise<SuiteRun> {
  const prepared = suiteRecipe(suite);
  const outputDir = options.outputDir ?? prepared.outputDir;
  assertOutputExcludesConfig(outputDir, prepared.loaded.path);
  const onCleanupError = options.onCleanupError ?? ((error: unknown) => {
    console.warn(`Warning: temporary run workspace cleanup: ${error instanceof Error ? error.message : String(error)}`);
  });
  const onLateCompensationError: LateCompensationHandler = (failure) => {
    onCleanupError(new Error(`Late compensation failed for ${failure.label}: ${failure.error.message}`));
  };
  return publishRun(outputDir, (_workDir, workspace) => runSuiteInWorkspace(prepared, workspace, options, onLateCompensationError), { onCleanupError, sealTimeoutMs: prepared.loaded.config.cleanupTimeoutMs });
}
