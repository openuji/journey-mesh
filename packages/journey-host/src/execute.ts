import { isAbsolute, relative, resolve, sep } from "node:path";
import { sourceIdentity } from "@openuji/journey-plugin";
import { releaseService, startService, startServices } from "./services.js";
import type { ServiceOutputRef } from "./config/schema.js";
import { immutableSnapshot, type JourneyObserverOutput } from "@openuji/journey-core";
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

function validateObserverOutput(output: JourneyObserverOutput, seenIds: ReadonlySet<string>, result: RunResult): JourneyObserverOutput {
  if (!output || typeof output.id !== "string" || typeof output.kind !== "string" || !Array.isArray(output.measurements) || !Array.isArray(output.errors)) {
    throw new Error("Invalid observer output");
  }
  if (seenIds.has(output.id)) throw new Error(`Duplicate observer output ${output.id}`);
  const keys = new Set<string>();
  for (const metric of output.measurements) validateMeasurement(metric, keys, result);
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
    plan: test.plan, ...verdict, files: [] });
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
  workDir: string,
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
      const values = await startServices(resources, prepared.services, {
        start(entry, inputs) {
          const artifacts = workspace.evidenceStore(serviceFilesPrefix(entry.key));
          attempts.push(artifacts);
          return startService(entry, prepared.loaded, inputs, workDir, options.signal, artifacts, publisher(entry.key));
        },
        release: (service) => releaseService(service, publisher(service.key)),
        started(service) {
          if (service.lease.provenance !== undefined) provenance.set(service.key, immutableSnapshot(service.lease.provenance));
        }
      });
      if (prepared.target) target = sourceIdentity(values[prepared.target.service]?.[prepared.target.output]);
      for (const test of prepared.tests) {
        runtimeTests.push(await test.assemble({
          values, createStore: (componentPath) => workspace.evidenceStore(`${testFilesPrefix(test.id)}/${componentPath}`), observations: observation.observable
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
  return publishRun(outputDir, (workDir, workspace) => runSuiteInWorkspace(prepared, workDir, workspace, options, onLateCompensationError), { onCleanupError, sealTimeoutMs: prepared.loaded.config.cleanupTimeoutMs });
}
