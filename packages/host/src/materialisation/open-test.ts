import type { ModelMaterialisation } from "@journey-mesh/plugin";
import type { JourneyPlanOperation } from "@journey-mesh/runner";
import { prepareExecutors, prepareFixtures, requiredServices, requireExecutorMaterialisation, validateExecutorInputs, type ExecutorRecipe } from "../assemble.js";
import { resolveTest, type ResolvedTest } from "../compile.js";
import type { LoadedSuiteConfig } from "../config/load.js";
import type { TestConfig } from "../config/schema.js";
import { pluginContext, preflightArtifacts, type ContextInput } from "../plugins/context.js";
import type { ComponentOf, PluginLoader } from "../plugins/loader.js";
import { loadServices, orderServices, outputContracts, type LoadedService } from "../services.js";

/** A test with everything loaded against its path, while the movements of the path are still open. */
export type OpenTest = ResolvedTest & Readonly<{
  test: TestConfig;
  loaded: LoadedSuiteConfig;
  model: ModelMaterialisation;
  fixtures: Awaited<ReturnType<typeof prepareFixtures>>;
  executors: readonly ExecutorRecipe[];
  services: readonly LoadedService[];
  /** What every plugin context of the test has in common. */
  context: Omit<ContextInput, "artifacts" | "operations">;
}>;

/** Load a test against its open path for `journey-mesh materialise`. */
export async function openTest(
  test: TestConfig, loaded: LoadedSuiteConfig, plugins: PluginLoader, compiler: ComponentOf<"model">, serviceCache?: Map<string, LoadedService>
): Promise<OpenTest> {
  await requireExecutorMaterialisation(test, loaded, plugins);
  const resolved = await resolveTest(test, compiler, loaded.path, loaded.env);
  const { compiled } = resolved;
  const context = { configPath: loaded.path, env: loaded.env, testId: test.id, segments: compiled.segments, mode: "materialise" as const };
  const contextFor = (operations: readonly JourneyPlanOperation[]) => pluginContext({ ...context, operations, artifacts: preflightArtifacts });
  const fixtures = await prepareFixtures(test, compiled, loaded, plugins, contextFor(compiled.plan.operations));
  const executors = await prepareExecutors(test, compiled, [], loaded, plugins, contextFor);
  const services = await loadServices(loaded, plugins, orderServices(loaded.config.services, requiredServices(test, loaded)), undefined, serviceCache);
  const contracts = outputContracts(services);
  fixtures.validateInputs(contracts);
  validateExecutorInputs(executors, contracts);
  return Object.freeze({ ...resolved, test, loaded, model: compiler.materialisation!, fixtures, executors, services, context });
}
