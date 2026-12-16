import { randomUUID } from "node:crypto";
import { serviceFilesPrefix } from "@journey-mesh/run-record";
import { errorToJourneyRunError, withDeadline } from "@journey-mesh/runner";
import { fixtureServices, loadSuiteModel, prepareFixtures, testContextBase, testTimeoutMs } from "./assemble.js";
import { compileTest, resolveTest, testPathOf } from "./compile.js";
import { JourneyConfigError, loadSuiteConfig } from "./config/load.js";
import { pluginContext, preflightArtifacts } from "./plugins/context.js";
import { pluginLoader } from "./plugins/loader.js";
import { loadBoundServices, startServices, withServiceWorkspace } from "./services.js";

type ManualOptions = Readonly<{ test: string; inputMode?: string; signal?: AbortSignal; env?: Record<string, string | undefined> }>;
type ManualSession = Readonly<{ test: string; inputMode: string; access: readonly string[] }>;

async function prepareManual(path: string, options: ManualOptions) {
  const loaded = await withDeadline(() => loadSuiteConfig(path, options.env),
    { label: "Manual configuration", timeoutMs: 600_000, signal: options.signal });
  const selected = loaded.config.tests.find((item) => item.id === options.test);
  if (!selected) throw new JourneyConfigError(`Unknown test ${options.test}`);
  const test = options.inputMode === undefined ? selected : { ...selected, inputModes: selected.inputModes.filter((mode) => mode.id === options.inputMode) };
  if (!test.inputModes.length) throw new JourneyConfigError(`Unknown input mode ${options.inputMode} for test ${test.id}`);
  let setupMs: number;
  try { setupMs = testTimeoutMs(test, loaded); }
  catch (error) { throw new JourneyConfigError(errorToJourneyRunError(error).message, { testId: test.id }); }
  const prepare = async () => {
    const plugins = pluginLoader(loaded.path, loaded.env);
    const compiler = await loadSuiteModel(loaded, plugins, "manual", test.id);
    // No step is performed, so a test with a materialisation stays on its resolved path with no fabricated plan.
    const compiled = test.materialisation === undefined ? await compileTest(test, compiler, loaded.path, loaded.env) : undefined;
    const resolved = compiled ? testPathOf(compiled) : await resolveTest(test, compiler, loaded.path, loaded.env);
    const fixtureContext = { ...testContextBase(test, resolved.segments, loaded, "manual"), steps: resolved.steps };
    const fixtures = await prepareFixtures(test, resolved, loaded, plugins, pluginContext({ ...fixtureContext, artifacts: preflightArtifacts }), compiled?.plan);
    const inputMode = fixtures.applicable[0];
    if (!inputMode) throw new Error(`Test ${test.id} has no applicable input mode ${options.inputMode ?? ""}`.trim());
    const { services, contracts } = await loadBoundServices(loaded, plugins, fixtureServices(test), "manual");
    fixtures.validateInputs(contracts);
    return { loaded, test, plan: compiled?.plan, fixtures, fixtureContext, inputMode, services, setupMs };
  };
  return withDeadline(() => prepare().catch((error: unknown) => {
    throw new JourneyConfigError(errorToJourneyRunError(error).message, { testId: test.id });
  }), { label: "Manual preflight", timeoutMs: setupMs, signal: options.signal });
}

/** Holds a single prepared environment for the duration of the caller's walkthrough. */
export async function withManualEnvironment(path: string, options: ManualOptions, visit: (session: ManualSession) => Promise<void>): Promise<void> {
  const { loaded, test, plan, fixtures, fixtureContext, inputMode, services, setupMs } = await prepareManual(path, options);
  const setup = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, setup.signal]) : setup.signal;
  async function phase<T>(label: string, work: () => Promise<T>): Promise<T> {
    const timer = setTimeout(() => setup.abort(new Error(`${label} exceeded ${setupMs}ms`)), setupMs);
    try { return await work(); } finally { clearTimeout(timer); }
  }
  await withServiceWorkspace(loaded, { signal, onLateCompensationError: (failure) => console.error(failure.error.message) }, async (workspace, scope, usage) => {
    const access: string[] = [];
    const values = await phase("Manual provisioning", () => startServices(scope, services, {
      loaded, signal, usage, mode: "manual", store: (key) => workspace.evidenceStore(serviceFilesPrefix(key)),
      bound: (_key, binding) => access.push(...(binding.access ?? []))
    }));
    let executionFailed = true;
    await phase("Manual setup", async () => {
      const environment = await scope.run("create environment", () => fixtures.createEnvironment(values, usage, () =>
        pluginContext({ ...fixtureContext, artifacts: workspace.evidenceStore("environment") })));
      const context = { ...(plan ? { plan } : {}), inputMode, signal, runId: randomUUID(), executionId: inputMode.id };
      scope.defer("Environment teardown", (cleanup) => environment?.teardown?.({ context: { ...context, signal: cleanup }, executionFailed }));
      await scope.run("environment setup", () => environment?.setup?.(context, scope));
      signal.throwIfAborted();
    });
    await visit({ test: test.id, inputMode: inputMode.id, access: Object.freeze(access) });
    executionFailed = false;
  }, (errors) => {
    if (errors.length) throw new AggregateError(errors, errors.map((error) => error.message).join("; "));
  });
}
