import { resolve } from "node:path";
import type { JourneyModelCompiler } from "@journey-mesh/plugin";
import { type SuiteRun } from "@journey-mesh/run-record";
import type { JourneyProgressSink } from "@journey-mesh/runner";
import { asConfigError } from "./config/errors.js";
import { JourneyConfigError, loadSuiteConfig, type LoadedSuiteConfig } from "./config/load.js";
import type { TestConfig } from "./config/schema.js";
import { compileTest, type CompiledTest } from "./compile.js";
import { prepareTest, type PreparedTest } from "./assemble.js";
import type { SuiteDiscovery } from "./discovery.js";
import { executeSuite, preparedSuite, suiteRecipe, type PreparedSuite } from "./execute.js";
import { acceptMaterialisation, documentPath, requireRecordedPath } from "./materialisation/accept.js";
import { openTest } from "./materialisation/open-test.js";
import type { MaterialisationRecord } from "./materialisation/record.js";
import { pluginContext, preflightArtifacts } from "./plugins/context.js";
import { pluginLoader, type PluginLoader } from "./plugins/loader.js";
import { assertSourceIdentityTarget, loadServices, orderServices, outputContracts, outputDirectory } from "./services.js";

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
  /** A discovery run (`journey-mesh discover`); a test run never sets it. */
  discovery?: SuiteDiscovery;
};

/** The selected tests. A `materialisation` given for one of them replaces its configured path. */
export function selectTests({ config }: LoadedSuiteConfig, { test: id, materialisation }: Pick<RunSuiteOptions, "test" | "materialisation">): readonly TestConfig[] {
  const selected = config.tests.filter((test) => id === undefined || test.id === id);
  if (!selected.length) throw new JourneyConfigError(`Unknown test ${id}`, { testIds: config.tests.map((test) => test.id) });
  return materialisation === undefined ? selected : selected.map((test) => ({ ...test, materialisation: resolve(materialisation) }));
}

/** The plan of a test: from its own generated document when it has one, with what was recorded about that. */
async function planTest(test: TestConfig, loaded: LoadedSuiteConfig, plugins: PluginLoader, compiler: JourneyModelCompiler): Promise<Readonly<{ compiled: CompiledTest; materialisation?: MaterialisationRecord }>> {
  if (test.materialisation === undefined) return { compiled: await compileTest(test, compiler, loaded.path, loaded.env) };
  const { document, record } = await acceptMaterialisation(documentPath(test.materialisation, loaded), await openTest(test, loaded, plugins, compiler));
  const compiled = await compileTest(test, compiler, loaded.path, loaded.env, document);
  requireRecordedPath(compiled, record, test);
  return { compiled, materialisation: record };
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
  const mode = options.discovery ? "discovery" as const : "test" as const;
  let current: string | undefined;
  try {
    const outputDir = outputDirectory(loaded, options.outputDir);
    const plugins = pluginLoader(loaded.path, loaded.env);
    const artifacts = preflightArtifacts;
    const suiteContext = (testId: string) => pluginContext({ configPath: loaded.path, env: loaded.env, testId, artifacts, mode });
    const compiler = await (await plugins.loadModel(config.model, "model", suiteContext("suite"))).create();
    const tests: PreparedTest[] = [];
    for (const test of selected) {
      current = test.id;
      if (options.discovery && test.materialisation !== undefined) throw new Error("A test with a materialisation cannot be discovered; its steps are generated with journey-mesh materialise");
      const { compiled, ...performed } = await planTest(test, loaded, plugins, compiler);
      tests.push(await prepareTest(test, compiled, { loaded, plugins, artifacts: preflightArtifacts, ...performed, ...(options.discovery ? { discovery: options.discovery } : {}) }));
    }
    current = undefined;
    const keys = [...new Set(tests.flatMap((test) => test.services))];
    const services = await loadServices(loaded, plugins, orderServices(config.services, keys));
    assertSourceIdentityTarget(loaded, services);
    const runtimeObservers = await Promise.all(config.runtimeObservers.map((observer, index) =>
      plugins.load("runtime-observer", observer, `runtimeObservers[${index}]`, suiteContext("suite"))));
    const contracts = outputContracts(services);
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
