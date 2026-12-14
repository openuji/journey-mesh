import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { serviceFilesPrefix } from "@journey-mesh/run-record";
import { withEvidenceWorkspace } from "@journey-mesh/run-record/node";
import { timeoutMs } from "@journey-mesh/plugin";
import { errorToJourneyRunError, withDeadline, withResourceScope } from "@journey-mesh/runner";
import { fixtureServices, prepareFixtures } from "./assemble.js";
import { compileTest, resolveTest } from "./compile.js";
import { interpolate, JourneyConfigError, loadSuiteConfig } from "./config/load.js";
import { pluginContext, preflightArtifacts } from "./plugins/context.js";
import { pluginLoader } from "./plugins/loader.js";
import { loadServices, orderServices, outputContracts, scopeErrors, ServiceUsage, startServices } from "./services.js";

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
  try { setupMs = timeoutMs(interpolate(test.timeoutMs, loaded.env, "timeoutMs"), 600_000, "timeoutMs"); }
  catch (error) { throw new JourneyConfigError(errorToJourneyRunError(error).message, { testId: test.id }); }
  const prepare = async () => {
    const plugins = pluginLoader(loaded.path, loaded.env);
    const common = { configPath: loaded.path, env: loaded.env, testId: test.id, mode: "manual" as const };
    const context = pluginContext({ ...common, artifacts: preflightArtifacts });
    const compiler = await (await plugins.loadModel(loaded.config.model, "model", context)).create();
    // No step is performed, so a test with a materialisation needs no more than its path.
    const compiled = test.materialisation === undefined
      ? await compileTest(test, compiler, loaded.path, loaded.env)
      : (await resolveTest(test, compiler, loaded.path, loaded.env)).compiled;
    const fixtureContext = { ...common, operations: compiled.plan.operations, segments: compiled.segments };
    const fixtures = await prepareFixtures(test, compiled, loaded, plugins, pluginContext({ ...fixtureContext, artifacts: preflightArtifacts }));
    const inputMode = fixtures.applicable[0];
    if (!inputMode) throw new Error(`Test ${test.id} has no applicable input mode ${options.inputMode ?? ""}`.trim());
    const services = await loadServices(loaded, plugins, orderServices(loaded.config.services, fixtureServices(test)), "manual");
    fixtures.validateInputs(outputContracts(services));
    return { loaded, test, plan: compiled.plan, fixtures, fixtureContext, inputMode, services, setupMs };
  };
  return withDeadline(() => prepare().catch((error: unknown) => {
    throw new JourneyConfigError(errorToJourneyRunError(error).message, { testId: test.id });
  }), { label: "Manual preflight", timeoutMs: setupMs, signal: options.signal });
}

/** Holds a single prepared environment for the duration of the caller's walkthrough. */
export async function withManualEnvironment(path: string, options: ManualOptions, visit: (session: ManualSession) => Promise<void>): Promise<void> {
  const { loaded, test, plan, fixtures, fixtureContext, inputMode, services, setupMs } = await prepareManual(path, options);
  const cleanupTimeoutMs = loaded.config.cleanupTimeoutMs;
  await withEvidenceWorkspace(tmpdir(), async (_directory, workspace) => {
    const setup = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, setup.signal]) : setup.signal;
    async function phase<T>(label: string, work: () => Promise<T>): Promise<T> {
      const timer = setTimeout(() => setup.abort(new Error(`${label} exceeded ${setupMs}ms`)), setupMs);
      try { return await work(); } finally { clearTimeout(timer); }
    }
    const usage = new ServiceUsage(loaded.config.services);
    const result = await withResourceScope({ signal, cleanupTimeoutMs, onLateCompensationError: (failure) => console.error(failure.error.message) }, async (scope) => {
      const access: string[] = [];
      const values = await phase("Manual provisioning", () => startServices(scope, services, {
        loaded, signal, usage, mode: "manual", store: (key) => workspace.evidenceStore(serviceFilesPrefix(key)),
        bound: (_key, binding) => access.push(...(binding.access ?? []))
      }));
      let executionFailed = true;
      await phase("Manual setup", async () => {
        const environment = await scope.run("create environment", () => fixtures.createEnvironment(values, usage, () =>
          pluginContext({ ...fixtureContext, artifacts: workspace.evidenceStore("environment") })));
        const context = { plan, inputMode, signal, runId: randomUUID(), executionId: inputMode.id };
        scope.defer("Environment teardown", (cleanup) => environment?.teardown?.({ context: { ...context, signal: cleanup }, executionFailed }));
        await scope.run("environment setup", () => environment?.setup?.(context, scope));
        signal.throwIfAborted();
      });
      await visit({ test: test.id, inputMode: inputMode.id, access: Object.freeze(access) });
      executionFailed = false;
    });
    const errors = scopeErrors(result);
    if (errors.length) throw new AggregateError(errors, errors.map((error) => error.message).join("; "));
  }, { sealTimeoutMs: cleanupTimeoutMs, onCleanupError: (error) => console.warn(errorToJourneyRunError(error).message) });
}
