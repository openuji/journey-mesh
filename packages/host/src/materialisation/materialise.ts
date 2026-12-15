import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  MaterialisationError, type DerivedWays, type MaterialisationFailure, type MaterialisationProvider,
  type MaterialisingExecutor, type ModelMaterialisation, type MovementModalities, type RequiredMovement, type ResolvedPathStep
} from "@journey-mesh/plugin";
import { serviceFilesPrefix, testFilesPrefix } from "@journey-mesh/run-record";
import type { RunWorkspace } from "@journey-mesh/run-record/node";
import {
  createFunctionalBudget, declaredMovementModalities, errorToJourneyRunError, routedExecutor, selectDeclaredDecision, withJourneySession,
  type EntryTarget, type FunctionalBudget, type InputModalityDecision, type JourneyEnvironment,
  type JourneyRunError, type JourneySession, type JourneySessionContext, type ResourceDisposition, type TransitionPlanOperation
} from "@journey-mesh/runner";
import {
  createTestRuntimeContext, executorDependencies, loadBoundTest, loadSuiteModel, requireExecutorMaterialisation,
  testTimeoutMs, validateExecutors, type ExecutorRecipe, type PreparedFixtures, type TestContextBase
} from "../assemble.js";
import { compileTest, resolveTest, segmentOf, type OpenMovement, type ResolvedTest } from "../compile.js";
import { asConfigError, JourneyConfigError } from "../config/errors.js";
import { loadSuiteConfig, type LoadedSuiteConfig } from "../config/load.js";
import type { TestConfig } from "../config/schema.js";
import type { ServiceValues } from "../inputs.js";
import { pluginLoader, type ComponentOf, type PluginLoader } from "../plugins/loader.js";
import { defaultOnCleanupError, ServiceUsage, startServices, unknownDispositionMessage, withServiceWorkspace, type LoadedService } from "../services.js";
import { selectTests, type RunSuiteOptions } from "../suite.js";
import { documentPath, inputModeFingerprints, requireOwnTarget, testFingerprints, type Fingerprint } from "./compatibility.js";
import { newRecord, offeredIn, pathOf, publication, type MaterialisationRecord, type MaterialisedOperation } from "./record.js";

export type MaterialiseOptions = Pick<RunSuiteOptions, "test" | "materialisation" | "env" | "signal" | "onCleanupError">;

/** An intended way that did not work while it was prepared. The document declares it all the same. */
export type CanonicalFailure = Readonly<{ inputMode: string; transition: string; message: string; continuedWith: string }>;
export type MaterialisedTest = Readonly<{ id: string; path: string }> & (
  | Readonly<{ kind: "materialised"; failures: readonly CanonicalFailure[]; unusedOptions: readonly string[] }>
  | Readonly<{ kind: "failed"; error: JourneyRunError }>
);
export type MaterialisedSuite = Readonly<{ tests: readonly MaterialisedTest[]; /** What went wrong outside the tests. */ errors: readonly JourneyRunError[] }>;

/** A test loaded and validated against its resolved semantic path for `journey-mesh materialise`. */
export type OpenTest = ResolvedTest & Readonly<{
  test: TestConfig; loaded: LoadedSuiteConfig; model: ModelMaterialisation;
  fixtures: PreparedFixtures; executors: readonly ExecutorRecipe[]; services: readonly LoadedService[]; context: TestContextBase;
}>;

/** Load a test against its resolved path (no `CompiledTest` or `JourneyPlan`) for materialisation. */
export async function openTest(
  test: TestConfig, loaded: LoadedSuiteConfig, plugins: PluginLoader, compiler: ComponentOf<"model">, serviceCache?: Map<string, LoadedService>
): Promise<OpenTest> {
  await requireExecutorMaterialisation(test, loaded, plugins);
  const resolved = await resolveTest(test, compiler, loaded.path, loaded.env);
  const bound = await loadBoundTest(test, resolved, loaded, plugins, "materialise", serviceCache);
  return Object.freeze({ ...resolved, ...bound, executors: validateExecutors(bound.executors, resolved, []), test, loaded, model: compiler.materialisation! });
}

type Candidate = Readonly<{ open: OpenTest; path: string; fingerprints: readonly Fingerprint[] }>;
type Runtime = Readonly<{ compiler: ComponentOf<"model">; workspace: RunWorkspace; usage: ServiceUsage; values: ServiceValues; signal?: AbortSignal; onCleanupError(error: unknown): void }>;
type PreparedMovement = OpenMovement & Pick<MaterialisedOperation, "expectedStart" | "actualPosition" | "result"> & Readonly<{ operation: TransitionPlanOperation; ways?: DerivedWays }>;
type PreparedInputMode = Readonly<{ id: string; movements: readonly PreparedMovement[] }>;
type DecidedOperation = Readonly<{ operation: TransitionPlanOperation; decision: InputModalityDecision }>;
type DerivationInput = Readonly<{
  steps: readonly ResolvedPathStep[]; movements: ReadonlyMap<string, OpenMovement>; model: ModelMaterialisation;
  context: JourneySessionContext; providerOf(step: EntryTarget): MaterialisationProvider;
}>;

/**
 * Generate the document of each selected test that has a `materialisation` path. Every test passes preflight before a
 * service starts, and each is published on its own: one that fails leaves its previous document as it was.
 */
export async function materialiseSuite(path: string, options: MaterialiseOptions = {}): Promise<MaterialisedSuite> {
  const { loaded, compiler, candidates } = await prepareMaterialisation(path, options);
  const { signal, onCleanupError = defaultOnCleanupError } = options;
  const services = [...new Map(candidates.flatMap(({ open }) => open.services.map((service) => [service.key, service]))).values()];
  const tests = new Map<string, MaterialisedTest>();
  return withServiceWorkspace(loaded, { signal, onCleanupError, onLateCompensationError: ({ error }) => onCleanupError(error) }, async (workspace, scope, usage) => {
    const values = await startServices(scope, services, { loaded, signal, usage, store: (key) => workspace.evidenceStore(serviceFilesPrefix(key)) });
    for (const candidate of candidates) {
      signal?.throwIfAborted();
      const { id } = candidate.open.test;
      const { outcome, resourceDisposition } = await materialiseTest(candidate, { compiler, workspace, usage, values, signal, onCleanupError });
      tests.set(id, { id, path: candidate.path, ...outcome });
      if (resourceDisposition.kind === "unknown") throw new Error(unknownDispositionMessage("", id));
    }
  }, (errors) => Object.freeze({
    errors,
    tests: candidates.map(({ open: { test: { id } }, path: target }) => tests.get(id) ?? { id, path: target, kind: "failed" as const, error: errors[0]! })
  }));
}

async function prepareMaterialisation(configPath: string, options: MaterialiseOptions) {
  const loaded = await loadSuiteConfig(configPath, options.env);
  const selected = selectTests(loaded, options).filter((test) => test.materialisation !== undefined);
  if (!selected.length) throw new JourneyConfigError(options.test === undefined ? "No test names a materialisation to generate" : `Test ${options.test} names no materialisation to generate`, { testId: options.test });
  const testIds = selected.map((test) => test.id);
  let testId: string | undefined;
  try {
    const plugins = pluginLoader(loaded.path, loaded.env);
    const compiler = await loadSuiteModel(loaded, plugins, "materialise");
    const serviceCache = new Map<string, LoadedService>();
    const candidates: Candidate[] = [];
    for (const test of selected) {
      testId = test.id;
      const open = await openTest(test, loaded, plugins, compiler, serviceCache);
      if (!open.fixtures.applicable.length) throw new Error(`Test ${test.id} has no applicable input mode`);
      const unsupportedMode = open.fixtures.applicable.find((mode) => !mode.selectModalities);
      if (unsupportedMode) throw new Error(`Test ${test.id}: input mode ${unsupportedMode.id} cannot select modalities for materialisation`);
      const path = documentPath(test.materialisation!, loaded);
      await requireOwnTarget(path, test.id);
      candidates.push({ open, path, fingerprints: await testFingerprints(open) });
    }
    return { loaded, compiler, candidates };
  } catch (error) { throw asConfigError(error, { testId, testIds }); }
}

async function materialiseTest(candidate: Candidate, runtime: Runtime): Promise<Readonly<{
  outcome: Readonly<{ kind: "materialised"; failures: readonly CanonicalFailure[]; unusedOptions: readonly string[] }> | Readonly<{ kind: "failed"; error: JourneyRunError }>;
  resourceDisposition: ResourceDisposition;
}>> {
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

/** Fresh materialising executors (never used by normal execution) and the environment, sharing runtime context helpers. */
async function assembleTest({ test, steps, executors: recipes, fixtures, context }: OpenTest, { workspace, values, usage }: Runtime) {
  const prefix = testFilesPrefix(test.id);
  const contextFor = createTestRuntimeContext(context, test.id, (componentPath) => workspace.evidenceStore(`${prefix}/${componentPath}`));
  const executors = new Map<string, MaterialisingExecutor>();
  for (const [index, recipe] of recipes.entries()) {
    const contextForRole = (role: string) => contextFor(recipe.steps, `executors/${index}/${role}`);
    const dependencies = { ...await executorDependencies(recipe, values, contextForRole), observers: [] };
    executors.set(recipe.name, await recipe.component.materialisation!.create(dependencies, contextForRole("executor")));
  }
  return { executors, environment: await fixtures.createEnvironment(values, usage, () => contextFor(steps, "environment")) };
}

function deriveInputMode(
  open: OpenTest, inputModeId: string, executors: ReadonlyMap<string, MaterialisingExecutor>, environment: JourneyEnvironment | undefined,
  { signal, withoutBudget }: FunctionalBudget, { onCleanupError }: Runtime
) {
  const executorOf = (step: EntryTarget) => executors.get(segmentOf(open, step).executor)!;
  const context: JourneySessionContext = { runId: randomUUID(), executionId: inputModeId, inputMode: open.fixtures.applicable.find(({ id }) => id === inputModeId)!, signal };
  return withJourneySession({
    executor: routedExecutor((step) => executorOf(step).executor, [...executors.values()].map(({ executor }) => executor)),
    context, environment, withoutBudget, cleanupTimeoutMs: open.loaded.config.cleanupTimeoutMs, onLateCompensationError: ({ error }) => onCleanupError(error)
  }, async (session) => ({
    outcome: { kind: "passed" as const },
    movements: await derivePath({ steps: open.steps, movements: open.movements, model: open.model, context, providerOf: (step) => executorOf(step).provider }, session)
  }));
}

async function derivePath(input: DerivationInput, session: JourneySession): Promise<readonly PreparedMovement[]> {
  const prepared: PreparedMovement[] = [];
  for (const step of input.steps) {
    await session.during(`operation ${step.id}`, async () => {
      input.context.signal?.throwIfAborted();
      await session.open(step);
      if (step.kind === "required-movement") prepared.push(await prepareMovement(input, session, input.movements.get(step.id)!));
      else await session.run(step).catch((error: unknown) => { throw afterMovement(prepared.at(-1), error); });
    });
  }
  return prepared;
}

async function prepareMovement(input: DerivationInput, session: JourneySession, open: OpenMovement): Promise<PreparedMovement> {
  const { movement } = open;
  const { model, context, providerOf } = input;
  const { inputMode } = context;
  const provider = providerOf(movement);
  const offered = provider.modalitiesFor(movement);
  if (!inputMode.selectModalities) throw new Error(`Input mode ${inputMode.id} cannot select modalities for materialisation of transition ${movement.transition.id}`);
  const modalities = declaredMovementModalities(movement, await inputMode.selectModalities(movement, offered, context), offered, inputMode.id);
  const { canonical } = modalities;
  const { ways, ...position } = await provider.derive(movement, { canonical, fallbacks: modalities.fallbacks.filter((id) => id !== canonical) });
  // Every movement crosses `model.complete` before entering `JourneySession.run`, including producer text entry without ways.
  const complete = async (payload: Readonly<{ ways: DerivedWays }> | Readonly<{ producerModalityId: string }>): Promise<DecidedOperation> => {
    const operation = await model.complete({ ...open, ...payload });
    return { operation, decision: (await selectDeclaredDecision(operation, context))! };
  };
  const first = await complete(ways ? { ways } : { producerModalityId: canonical });
  const failure = await session.run(first.operation, { ...first.decision, fallbacks: first.decision.fallbacks ?? [] }).then(() => undefined, (error: unknown) => ({ error }));
  if (!failure) return { ...open, ...position, operation: first.operation, ...(ways ? { ways } : {}), result: { kind: "performed" } };
  const { message } = errorToJourneyRunError(failure.error);
  const unreachable = (reason: string) => failed(movement, "unreachable-destination", `the intended way failed (${message}), and no other led on: ${reason}`, failure.error);
  if (!ways) throw unreachable("it takes no steps, so no other way can be declared for it");
  const { operation, ways: used, continuedWith } = await continueMovement(session, open, provider, modalities, ways, first, failure.error, (derived) => complete({ ways: derived }), unreachable);
  return { ...open, ...position, operation, ways: used, result: { kind: "failed", message, continuedWith } };
}

async function continueMovement(
  session: JourneySession, open: OpenMovement, provider: MaterialisationProvider, modalities: MovementModalities, ways: DerivedWays,
  first: DecidedOperation, failure: unknown, completed: (derived: DerivedWays) => Promise<DecidedOperation>, unreachable: (reason: string) => MaterialisationError
): Promise<Readonly<{ operation: TransitionPlanOperation; ways: DerivedWays; continuedWith: string }>> {
  const prepared = await session.continueWith(first.operation, first.decision, failure);
  if (prepared.kind === "continued") return { operation: first.operation, ways, continuedWith: prepared.materializationId };
  const { canonical } = modalities;
  if (prepared.kind === "refused" || !modalities.fallbacks.includes(canonical)) throw unreachable(prepared.reason);
  const authorized = await session.authorizeContinuation(prepared.failure);
  if (authorized.kind === "refused") throw unreachable(`${prepared.reason}; ${authorized.reason}`);
  const searched = await provider.search(open.movement, canonical);
  if ("none" in searched) throw unreachable(`${prepared.reason}; ${searched.none}`);
  const withFound = { ...ways, fallbacks: [...ways.fallbacks, searched.found] };
  const second = await completed(withFound);
  const tried = new Set(first.decision.fallbacks?.map(({ id }) => id));
  const untried = second.decision.fallbacks?.filter(({ id }) => !tried.has(id)) ?? [];
  const continued = await session.continueWith(second.operation, { ...second.decision, fallbacks: untried }, prepared.failure);
  if (continued.kind !== "continued") throw unreachable(`${prepared.reason}; ${continued.reason}`);
  return { operation: second.operation, ways: withFound, continuedWith: continued.materializationId };
}

/** The document and its record. The plan compiled from the document must hold exactly what was performed. */
async function generate({ open, fingerprints }: Candidate, prepared: readonly PreparedInputMode[], compiler: ComponentOf<"model">): Promise<Readonly<{ document: string; record: MaterialisationRecord }>> {
  const { test, loaded, model, executors } = open;
  const document = await model.write(test.id, prepared.flatMap(({ movements }) => movements.flatMap(({ source, movement, ways }) => ways ? [{ source, movement, ways }] : [])));
  const { plan } = await compileTest(test, compiler, loaded.path, loaded.env, document);
  const inputModes = prepared.map(({ id, movements }) => ({
    id, fingerprints: inputModeFingerprints(loaded, open.fixtures.selectorRecipes, test.inputModes.find((mode) => mode.id === id)!), operations: movements.map(recorded)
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
  return { operation: id, ...(materializations[0] ? { canonical: materializations[0].id } : {}), fallbacks: fallbacks.map((fallback) => fallback.id), expectedStart, actualPosition, result };
}

const canonicalFailures = ({ id, movements }: PreparedInputMode): readonly CanonicalFailure[] => movements.flatMap(({ operation: { transition }, result }) =>
  result.kind === "failed" ? [{ inputMode: id, transition: transition.label ?? transition.id, message: result.message, continuedWith: result.continuedWith }] : []);

const afterMovement = (last: PreparedMovement | undefined, error: unknown): unknown => last
  ? failed(last.operation, "unreachable-destination", `it was performed, but what follows was not observed: ${errorToJourneyRunError(error).message}`, error)
  : error;

const failed = ({ transition }: Pick<RequiredMovement | TransitionPlanOperation, "transition">, kind: MaterialisationFailure["kind"], message: string, cause: unknown): MaterialisationError =>
  new MaterialisationError({ kind, message: `${transition.label ? `${transition.label} (${transition.id})` : transition.id}: ${message}` }, { cause });
