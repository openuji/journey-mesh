import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import type { JourneyPluginContext, MaterialisingExecutor } from "@journey-mesh/plugin";
import { serviceFilesPrefix, testFilesPrefix } from "@journey-mesh/run-record";
import { withEvidenceWorkspace, type RunWorkspace } from "@journey-mesh/run-record/node";
import {
  createFunctionalBudget, errorToJourneyRunError, routedExecutor, withJourneySession, withResourceScope,
  type FunctionalBudget, type JourneyEnvironment, type JourneyPlanOperation, type JourneyRunError, type ResourceDisposition, type TransitionPlanOperation
} from "@journey-mesh/runner";
import { executorDependencies, testTimeoutMs } from "../assemble.js";
import { compileTest, segmentOf } from "../compile.js";
import { asConfigError, JourneyConfigError } from "../config/errors.js";
import { loadSuiteConfig, type LoadedSuiteConfig } from "../config/load.js";
import type { ServiceValues } from "../inputs.js";
import { pluginContext, preflightArtifacts } from "../plugins/context.js";
import { pluginLoader, type ComponentOf } from "../plugins/loader.js";
import { scopeErrors, ServiceUsage, startServices } from "../services.js";
import { selectTests, type RunSuiteOptions } from "../suite.js";
import { documentPath } from "./accept.js";
import { derivePath, type PreparedMovement } from "./derive.js";
import { inputModeFingerprints, testFingerprints, type Fingerprint } from "./fingerprints.js";
import { openTest, type OpenTest } from "./open-test.js";
import { newRecord, offeredIn, pathOf, publication, readMaterialisation, type MaterialisationRecord, type MaterialisedOperation } from "./record.js";

export type MaterialiseOptions = Pick<RunSuiteOptions, "test" | "materialisation" | "env" | "signal" | "onCleanupError">;

/** An intended way that did not work while it was prepared. The document declares it all the same. */
export type CanonicalFailure = Readonly<{ inputMode: string; transition: string; message: string; continuedWith: string }>;
export type MaterialisedTest = Readonly<{ id: string; path: string }> & (
  | Readonly<{ kind: "materialised"; failures: readonly CanonicalFailure[]; unusedOptions: readonly string[] }>
  | Readonly<{ kind: "failed"; error: JourneyRunError }>
);
export type MaterialisedSuite = Readonly<{ tests: readonly MaterialisedTest[]; /** What went wrong outside the tests. */ errors: readonly JourneyRunError[] }>;

/** A test that passed preflight. */
type Candidate = Readonly<{ open: OpenTest; path: string; fingerprints: readonly Fingerprint[] }>;
type Prepared = Readonly<{ loaded: LoadedSuiteConfig; compiler: ComponentOf<"model">; candidates: readonly Candidate[] }>;
type Runtime = Readonly<{ compiler: ComponentOf<"model">; workspace: RunWorkspace; usage: ServiceUsage; values: ServiceValues; signal?: AbortSignal; onCleanupError(error: unknown): void }>;

/**
 * Generate the document of each selected test that has a `materialisation` path. Every test passes preflight before a
 * service starts, and each is published on its own: one that fails leaves its previous document as it was.
 */
export async function materialiseSuite(path: string, options: MaterialiseOptions = {}): Promise<MaterialisedSuite> {
  const { loaded, compiler, candidates } = await prepareMaterialisation(path, options);
  const { signal, onCleanupError = (error: unknown) => console.warn(errorToJourneyRunError(error).message) } = options;
  const { cleanupTimeoutMs } = loaded.config;
  // Every test lists its services with their dependencies first.
  const services = [...new Map(candidates.flatMap(({ open }) => open.services.map((service) => [service.key, service]))).values()];
  return withEvidenceWorkspace(tmpdir(), async (_directory, workspace) => {
    const tests = new Map<string, MaterialisedTest>();
    const settlement = await withResourceScope({ signal, cleanupTimeoutMs, onLateCompensationError: ({ error }) => onCleanupError(error) }, async (scope) => {
      const usage = new ServiceUsage(loaded.config.services);
      const values = await startServices(scope, services, { loaded, signal, usage, store: (key) => workspace.evidenceStore(serviceFilesPrefix(key)) });
      for (const candidate of candidates) {
        signal?.throwIfAborted();
        const { id } = candidate.open.test;
        const { outcome, resourceDisposition } = await materialiseTest(candidate, { compiler, workspace, usage, values, signal, onCleanupError });
        tests.set(id, { id, path: candidate.path, ...outcome });
        if (resourceDisposition.kind === "unknown") throw new Error(`Stopped after test ${id}: resource disposal is unknown; shared resources cannot be reused`);
      }
    });
    const errors = scopeErrors(settlement);
    return Object.freeze({
      errors,
      tests: candidates.map(({ open: { test: { id } }, path }) => tests.get(id) ?? { id, path, kind: "failed" as const, error: errors[0]! })
    });
  }, { sealTimeoutMs: cleanupTimeoutMs, onCleanupError });
}

async function prepareMaterialisation(configPath: string, options: MaterialiseOptions): Promise<Prepared> {
  const loaded = await loadSuiteConfig(configPath, options.env);
  const selected = selectTests(loaded, options).filter((test) => test.materialisation !== undefined);
  if (!selected.length) throw new JourneyConfigError(options.test === undefined ? "No test names a materialisation to generate" : `Test ${options.test} names no materialisation to generate`, { testId: options.test });
  const testIds = selected.map((test) => test.id);
  let testId: string | undefined;
  try {
    const plugins = pluginLoader(loaded.path, loaded.env);
    const context = pluginContext({ configPath: loaded.path, env: loaded.env, testId: "suite", artifacts: preflightArtifacts, mode: "materialise" });
    const compiler = await (await plugins.loadModel(loaded.config.model, "model", context)).create();
    const candidates: Candidate[] = [];
    for (const test of selected) {
      testId = test.id;
      const open = await openTest(test, loaded, plugins, compiler);
      if (!open.fixtures.applicable.length) throw new Error(`Test ${test.id} has no applicable input mode`);
      const path = documentPath(test.materialisation!, loaded);
      await requireOwnTarget(path, test.id);
      candidates.push({ open, path, fingerprints: await testFingerprints(open) });
    }
    return { loaded, compiler, candidates };
  } catch (error) { throw asConfigError(error, { testId, testIds }); }
}

/** Never replaces a file that it did not generate for the same test. */
async function requireOwnTarget(path: string, testId: string): Promise<void> {
  const existing = await readMaterialisation(path);
  if (!existing) return;
  if (!existing.record) throw new Error(`${path} exists and is not as journey-mesh generated it; restore it, remove it or name another path`);
  if (existing.record.test !== testId) throw new Error(`${path} was generated for test ${existing.record.test}`);
}

type TestOutcome = Readonly<{ kind: "materialised"; failures: readonly CanonicalFailure[]; unusedOptions: readonly string[] }> | Readonly<{ kind: "failed"; error: JourneyRunError }>;
type PreparedInputMode = Readonly<{ id: string; movements: readonly PreparedMovement[] }>;

async function materialiseTest(candidate: Candidate, runtime: Runtime): Promise<Readonly<{ outcome: TestOutcome; resourceDisposition: ResourceDisposition }>> {
  const { test, loaded } = candidate.open;
  const budget = createFunctionalBudget({ timeoutMs: testTimeoutMs(test, loaded), label: `Materialisation of test ${test.id}`, externalSignal: runtime.signal });
  let resourceDisposition: ResourceDisposition = { kind: "released" };
  try {
    const { executors, environment } = await assembleTest(candidate.open, runtime);
    const prepared: PreparedInputMode[] = [];
    for (const { id } of candidate.open.fixtures.applicable) {
      const settled = await deriveInputMode(candidate.open, id, executors, environment, budget, runtime);
      resourceDisposition = settled.resourceDisposition;
      if (settled.outcome.kind === "failed") return { outcome: settled.outcome, resourceDisposition };
      prepared.push({ id, movements: settled.value!.movements });
    }
    const { document, record } = await generate(candidate, prepared, runtime.compiler);
    for (const write of publication(candidate.path, document, record)) await write();
    const unusedOptions = [...executors.values()].flatMap(({ provider }) => provider.unusedOptions());
    return { outcome: { kind: "materialised", failures: prepared.flatMap(canonicalFailures), unusedOptions }, resourceDisposition };
  } catch (error) { return { outcome: { kind: "failed", error: errorToJourneyRunError(error) }, resourceDisposition }; }
  finally { budget.stop(); }
}

/** Fresh executors with their providers, and the environment, as a test run has them. */
async function assembleTest({ test, compiled, executors: recipes, fixtures, context }: OpenTest, { workspace, values, usage }: Runtime) {
  const contextFor = (operations: readonly JourneyPlanOperation[], componentPath: string): JourneyPluginContext => pluginContext({
    ...context, operations, artifacts: workspace.evidenceStore(`${testFilesPrefix(test.id)}/${componentPath}`), componentId: `tests/${encodeURIComponent(test.id)}/${componentPath}`
  });
  const executors = new Map<string, MaterialisingExecutor>();
  for (const [index, recipe] of recipes.entries()) {
    const contextForRole = (role: string) => contextFor(recipe.operations, `executors/${index}/${role}`);
    const dependencies = { ...await executorDependencies(recipe, values, contextForRole), observers: [] };
    executors.set(recipe.name, await recipe.component.materialisation!.create(dependencies, contextForRole("executor")));
  }
  return { executors, environment: await fixtures.createEnvironment(values, usage, () => contextFor(compiled.plan.operations, "environment")) };
}

function deriveInputMode(
  { compiled, movements, model, fixtures, loaded }: OpenTest, inputModeId: string, executors: ReadonlyMap<string, MaterialisingExecutor>, environment: JourneyEnvironment | undefined,
  { signal, withoutBudget }: FunctionalBudget, { onCleanupError }: Runtime
) {
  const executorOf = (operation: JourneyPlanOperation) => executors.get(segmentOf(compiled, operation).executor)!;
  const context = { runId: randomUUID(), executionId: inputModeId, inputMode: fixtures.applicable.find(({ id }) => id === inputModeId)!, signal };
  return withJourneySession({
    executor: routedExecutor((operation) => executorOf(operation).executor, [...executors.values()].map(({ executor }) => executor)),
    context, environment, withoutBudget, cleanupTimeoutMs: loaded.config.cleanupTimeoutMs, onLateCompensationError: ({ error }) => onCleanupError(error)
  }, async (session) => ({
    outcome: { kind: "passed" as const },
    movements: await derivePath({ operations: compiled.plan.operations, movements, model, context, providerOf: (operation) => executorOf(operation).provider }, session)
  }));
}

/** The document and its record. The plan made from the document must hold exactly what was performed. */
async function generate({ open, fingerprints }: Candidate, prepared: readonly PreparedInputMode[], compiler: ComponentOf<"model">): Promise<Readonly<{ document: string; record: MaterialisationRecord }>> {
  const { test, loaded, model, executors } = open;
  const document = await model.write(test.id, prepared.flatMap(({ movements }) => movements.flatMap(({ source, movement, ways }) => ways ? [{ source, movement, ways }] : [])));
  const { plan } = await compileTest(test, compiler, loaded.path, loaded.env, document);
  const inputModes = prepared.map(({ id, movements }) => ({
    id, fingerprints: inputModeFingerprints(open, test.inputModes.find((mode) => mode.id === id)!), operations: movements.map(recorded)
  }));
  const planned = new Map(plan.operations.map((operation) => [operation.id, operation]));
  for (const [index, { id, movements }] of prepared.entries()) for (const { operation } of movements) {
    if (isDeepStrictEqual(offeredIn(inputModes[index], id, planned.get(operation.id) as TransitionPlanOperation), operation)) continue;
    throw new Error(`The generated document does not perform ${operation.transition.id} as it was prepared in input mode ${id}`);
  }
  const policies = executors.map(({ name, component }) => ({ executor: name, ...component.materialisation!.inputs.policy }));
  return { document, record: newRecord({ test: test.id, fingerprints, policies, path: pathOf(plan.operations), inputModes }) };
}

function recorded({ operation: { id, interaction }, expectedStart, actualPosition, result }: PreparedMovement): MaterialisedOperation {
  const { materializations = [], fallbacks = [] } = interaction.kind === "input" ? interaction : {};
  return {
    operation: id, ...(materializations[0] ? { canonical: materializations[0].id } : {}), fallbacks: fallbacks.map((fallback) => fallback.id), expectedStart, actualPosition, result
  };
}

const canonicalFailures = ({ id, movements }: PreparedInputMode): readonly CanonicalFailure[] => movements.flatMap(({ operation: { transition }, result }) =>
  result.kind === "failed" ? [{ inputMode: id, transition: transition.label ?? transition.id, message: result.message, continuedWith: result.continuedWith }] : []);
