import { resolve } from "node:path";
import type { JourneyModelCompiler } from "@journey-mesh/plugin";
import { type SuiteRun } from "@journey-mesh/run-record";
import type { JourneyProgressSink } from "@journey-mesh/runner";
import { asConfigError } from "./config/errors.js";
import { JourneyConfigError, loadSuiteConfig, type LoadedSuiteConfig } from "./config/load.js";
import type { TestConfig } from "./config/schema.js";
import { compileTest, resolveTest } from "./compile.js";
import { bindTestServices, loadBoundTest, loadSuiteModel, prepareTest, requireExecutorMaterialisation, type PreparedTest } from "./assemble.js";
import { executeSuite, preparedSuite, suiteRecipe, type PreparedSuite } from "./execute.js";
import { acceptMaterialisationFile, componentFingerprints, documentFingerprints, documentFingerprintsMatch, documentPath, inputModeFingerprints, requireRecordedPath, requireRecordedResolution } from "./materialisation/compatibility.js";
import { readMaterialisation, waysOf } from "./materialisation/record.js";
import { pluginContext, preflightArtifacts } from "./plugins/context.js";
import { pluginLoader, type PluginLoader } from "./plugins/loader.js";
import { assertSourceIdentityTarget, loadBoundServices, outputDirectory, type LoadedService } from "./services.js";

export type RunSuiteOptions = {
  /** Run only this test; without it every test must pass preflight. */
  test?: string;
  env?: Record<string, string | undefined>;
  signal?: AbortSignal;
  progress?: readonly JourneyProgressSink[];
  outputDir?: string;
  onCleanupError?: (error: unknown) => void;
  /** Run only this input mode of each selected test. */
  inputMode?: string;
  /** Perform this document instead of the one the configuration names, relative to the working directory. Only with `test`. */
  materialisation?: string;
};

/** The selected tests. A `materialisation` given for one of them replaces its configured path. */
export function selectTests({ config }: LoadedSuiteConfig, { test: id, materialisation }: Pick<RunSuiteOptions, "test" | "materialisation">): readonly TestConfig[] {
  const selected = config.tests.filter((test) => id === undefined || test.id === id);
  if (!selected.length) throw new JourneyConfigError(`Unknown test ${id}`, { testIds: config.tests.map((test) => test.id) });
  return materialisation === undefined ? selected : selected.map((test) => ({ ...test, materialisation: resolve(materialisation) }));
}

/** Single-pass preflight for a test that performs a generated materialisation document. */
async function prepareMaterialisedTest(
  test: TestConfig, loaded: LoadedSuiteConfig, plugins: PluginLoader, compiler: JourneyModelCompiler, serviceCache: Map<string, LoadedService>
): Promise<PreparedTest> {
  await requireExecutorMaterialisation(test, loaded, plugins);
  if (!compiler.materialisation) throw new Error("The model plugin cannot plan with a materialisation");
  const path = documentPath(test.materialisation!, loaded);
  const file = await readMaterialisation(path);
  const docFingerprints = await documentFingerprints(test, loaded, compiler.materialisation);
  const canCompile = file?.record?.test === test.id && documentFingerprintsMatch(file.record, docFingerprints);
  const accept = async (fixtures: Awaited<ReturnType<typeof loadBoundTest>>["fixtures"], executors: Awaited<ReturnType<typeof loadBoundTest>>["executors"], services: readonly LoadedService[]) => {
    const fingerprints = [...docFingerprints, ...await componentFingerprints(executors, services, fixtures.environment)];
    return acceptMaterialisationFile(path, file, test, fingerprints, (mode) => inputModeFingerprints(loaded, fixtures.selectorRecipes, mode));
  };
  if (!canCompile) {
    // Reject missing, foreign or stale materialisations against the resolved path without fabricating a CompiledTest.
    const resolved = await resolveTest(test, compiler, loaded.path, loaded.env);
    const bound = await loadBoundTest(test, resolved, loaded, plugins, "test", serviceCache);
    await accept(bound.fixtures, bound.executors, bound.services);
    throw new Error(`The materialisation ${path} is outdated; run journey-mesh materialise --test ${test.id}`);
  }
  // What the model was given of the application's members is the record's own: nothing here reads an application.
  const recorded = file.record!;
  const compiled = await compileTest(test, compiler, loaded.path, loaded.env, {
    document: file.document, waysOf: (journeyItem) => waysOf(journeyItem, recorded), representationOf: (journeyItem) => recorded.path.find(({ journey }) => journey === journeyItem)?.representation
  });
  return prepareTest(test, compiled, {
    loaded, plugins, artifacts: preflightArtifacts,
    async acceptMaterialisation({ fixtures, executors }) {
      const services = await bindTestServices(test, loaded, plugins, fixtures, executors, serviceCache);
      const { record } = await accept(fixtures, executors, services);
      requireRecordedPath(compiled.plan.operations, record, test);
      requireRecordedResolution(compiled.segments, record, test);
      return record;
    }
  });
}

/** Preflight for a test without a materialisation path: permitted only when no movement requires user interaction. */
async function prepareNonInteractiveTest(
  test: TestConfig, loaded: LoadedSuiteConfig, plugins: PluginLoader, compiler: JourneyModelCompiler
): Promise<PreparedTest> {
  if (compiler.materialisation) {
    const { movements } = await resolveTest(test, compiler, loaded.path, loaded.env);
    if (movements.size > 0) {
      throw new Error(`Test ${test.id} requires user interaction and needs a materialisation: path generated with journey-mesh materialise`);
    }
  }
  const compiled = await compileTest(test, compiler, loaded.path, loaded.env);
  if (compiled.plan.operations.some((operation) => operation.kind === "transition" && operation.interaction.kind === "input")) {
    throw new Error(`Test ${test.id} requires user interaction and needs a materialisation: path generated with journey-mesh materialise`);
  }
  return prepareTest(test, compiled, { loaded, plugins, artifacts: preflightArtifacts });
}

/**
 * Preflight compiles selected tests, parses immutable settings and checks operations.
 * Runtime executors, observers, services and their evidence stores are constructed per run.
 */
export async function prepareSuite(path: string, options: RunSuiteOptions = {}): Promise<PreparedSuite> {
  const loaded = await loadSuiteConfig(path, options.env);
  const { config } = loaded;
  const testIds = config.tests.map((test) => test.id);
  const selected = selectTests(loaded, options).map((test) => {
    if (options.inputMode === undefined) return test;
    const inputModes = test.inputModes.filter((combination) => combination.id === options.inputMode);
    if (!inputModes.length) throw new JourneyConfigError(`Test ${test.id} has no input mode ${options.inputMode}`, { testId: test.id, testIds });
    return Object.freeze({ ...test, inputModes: Object.freeze(inputModes) });
  });
  let current: string | undefined;
  try {
    const outputDir = outputDirectory(loaded, options.outputDir);
    const plugins = pluginLoader(loaded.path, loaded.env);
    const suiteContext = (testId: string) => pluginContext({ configPath: loaded.path, env: loaded.env, testId, artifacts: preflightArtifacts, mode: "test" });
    const compiler = await loadSuiteModel(loaded, plugins, "test");
    const serviceCache = new Map<string, LoadedService>();
    const tests: PreparedTest[] = [];
    for (const test of selected) {
      current = test.id;
      tests.push(test.materialisation !== undefined
        ? await prepareMaterialisedTest(test, loaded, plugins, compiler, serviceCache)
        : await prepareNonInteractiveTest(test, loaded, plugins, compiler));
    }
    current = undefined;
    const keys = [...new Set(tests.flatMap((test) => test.services))];
    const { services, contracts } = await loadBoundServices(loaded, plugins, keys, undefined, serviceCache);
    assertSourceIdentityTarget(loaded, services);
    const runtimeObservers = await Promise.all(config.runtimeObservers.map((observer, index) =>
      plugins.load("runtime-observer", observer, `runtimeObservers[${index}]`, suiteContext("suite"))));
    for (const test of tests) test.validateInputs(contracts);
    return preparedSuite(Object.freeze({ ...(config.target ? { target: config.target } : {}), ...(config.label ? { label: config.label } : {}), outputDir, tests: Object.freeze(tests), services: Object.freeze(services), runtimeObservers: Object.freeze(runtimeObservers), loaded }));
  } catch (error) { throw asConfigError(error, { testId: current, testIds }); }
}

export async function validateSuite(path: string, options: RunSuiteOptions = {}): Promise<{ tests: readonly string[] }> {
  return { tests: suiteRecipe(await prepareSuite(path, options)).tests.map((test) => test.id) };
}

export async function runSuite(path: string, options: RunSuiteOptions = {}): Promise<SuiteRun> {
  return executeSuite(await prepareSuite(path, options), options);
}
