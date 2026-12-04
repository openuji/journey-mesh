import { timeoutMs, type ExecutorPlugin, type ClientPlugin, type JourneyArtifactStore, type JourneyObserverComponent, type JourneyPluginContext, type ExecutorObserverPlugin } from "@openuji/journey-plugin";
import { declaredEffectIds, routedExecutor, type JourneyExecutor, type JourneyEnvironment, type JourneyPlan, type JourneyPlanOperation, type JourneyProfile } from "@openuji/journey-runner";
import { interpolate, type LoadedSuiteConfig } from "./config/load.js";
import type { RuntimeObservable } from "./runtime-observable.js";
import type { ExecutorConfig, ProfileCombinationConfig, TestConfig } from "./config/schema.js";
import { segmentOf, type CompiledTest } from "./compile.js";
import { resolveInputs, validateInputs, type ServiceContracts, type ServiceValues } from "./inputs.js";
import { discoveryInput, undiscoverableExecutor, type SuiteDiscovery } from "./discovery.js";
import { pluginContext } from "./plugins/context.js";
import type { LoadedPlugin, PluginLoader } from "./plugins/loader.js";

/** Everything needed to execute one test. Constructing it allocates no automation resources. */
export type AssembledTest = Readonly<{
  id: string;
  plan: JourneyPlan;
  compiled: CompiledTest;
  executor: JourneyExecutor;
  profiles: readonly JourneyProfile[];
  environment?: JourneyEnvironment;
  observers: readonly JourneyObserverComponent[];
  /** Listed services and those the test's executor inputs reference. */
  services: readonly string[];
  artifacts: JourneyArtifactStore;
  timeoutMs: number;
}>;

export type RuntimeAssemblyInput = Readonly<{
  artifacts: JourneyArtifactStore;
  values: ServiceValues;
  observations?: RuntimeObservable;
}>;

/** Immutable prepared test recipe; runtime components and evidence stores are never retained here. */
export type PreparedTest = Readonly<{
  id: string;
  compiled: CompiledTest;
  services: readonly string[];
  timeoutMs: number;
  validateInputs(contracts: ServiceContracts): void;
  assemble(input: RuntimeAssemblyInput): Promise<AssembledTest>;
}>;

type PrepareInput = Readonly<{ loaded: LoadedSuiteConfig; load: PluginLoader; artifacts: JourneyArtifactStore; discovery?: SuiteDiscovery }>;
type ContextFactory = (operations: readonly JourneyPlanOperation[], observationSource?: string) => JourneyPluginContext;

type ExecutorRecipe = Readonly<{
  name: string;
  definition: ExecutorConfig;
  operations: readonly JourneyPlanOperation[];
  component: LoadedPlugin<"executor">;
  client?: LoadedPlugin<"client">;
  observers: readonly LoadedPlugin<"executor-observer">[];
}>;

const modeOf = (discovery: SuiteDiscovery | undefined) => discovery ? "discovery" as const : "test" as const;

function makeContextFactory(
  loaded: LoadedSuiteConfig,
  testId: string,
  compiled: CompiledTest,
  artifacts: JourneyArtifactStore,
  discovery?: SuiteDiscovery,
  observations?: RuntimeObservable
): ContextFactory {
  const mode = modeOf(discovery);
  return (operations, observationSource) => pluginContext({
    configPath: loaded.path, env: loaded.env, testId, artifacts, operations, aliases: compiled.aliases, mode,
    ...(observationSource && observations ? { observations: observations.publisher(observationSource) } : {})
  });
}

function compatible(executor: ExecutorPlugin, child: ClientPlugin | ExecutorObserverPlugin, label: string): void {
  if (child.kind === "client") {
    if (!executor.clientContract) throw new Error(`${label} cannot be used because the executor declares no client contract`);
    if (child.clientContract?.id !== executor.clientContract.id) {
      throw new Error(`${label} client contract ${child.clientContract?.id ?? "unspecified"} is incompatible with ${executor.clientContract.id}`);
    }
    return;
  }
  if (child.observationContract?.id !== executor.observationContract?.id) {
    throw new Error(`${label} observation contract ${child.observationContract?.id ?? "unspecified"} is incompatible with executor observation contract ${executor.observationContract?.id ?? "unspecified"}`);
  }
}

function requiredServices(test: TestConfig, loaded: LoadedSuiteConfig): readonly string[] {
  const fromInputs = test.journeys.flatMap((item) => Object.values(loaded.config.executors[item.executor].inputs).map((ref) => ref.service));
  return Object.freeze([...new Set([...test.services, ...fromInputs])]);
}

async function prepareExecutor(
  name: string,
  test: TestConfig,
  compiled: CompiledTest,
  loaded: LoadedSuiteConfig,
  load: PluginLoader,
  contextFor: ContextFactory,
  discovery?: SuiteDiscovery
): Promise<ExecutorRecipe> {
  const operations = Object.freeze(compiled.plan.operations.filter((operation) => segmentOf(compiled, operation).executor === name));
  const context = contextFor(operations);
  const definition = loaded.config.executors[name];
  const component = await load("executor", definition, `executors.${name}`, context, undefined, Object.keys(definition.inputs));
  // Rejected before any service starts: discovery never runs part of a test unchanged.
  if (discovery && !component.plugin.discovery) throw undiscoverableExecutor(test, name, definition.use);
  const clientLabel = `executors.${name}.client`;
  const client = definition.client
    ? await load("client", definition.client, clientLabel, context, (plugin) => compatible(component.plugin, plugin, clientLabel))
    : undefined;
  component.validate(client ? await client.create(undefined, context) : undefined);
  const observers: LoadedPlugin<"executor-observer">[] = [];
  if (!discovery) {
    for (const [index, observer] of definition.observers.entries()) {
      const label = `executors.${name}.observers[${index}]`;
      observers.push(await load("executor-observer", observer, label, context, (plugin) => compatible(component.plugin, plugin, label)));
    }
  }
  return Object.freeze({ name, definition, operations, component, ...(client ? { client } : {}), observers: Object.freeze(observers) });
}

async function prepareProfiles(
  combinations: readonly ProfileCombinationConfig[],
  loaded: LoadedSuiteConfig,
  load: PluginLoader,
  context: JourneyPluginContext
): Promise<ReadonlyMap<string, LoadedPlugin<"profile">>> {
  const recipes = new Map<string, LoadedPlugin<"profile">>();
  for (const combination of combinations) {
    for (const name of Object.values(combination.journeys)) {
      if (!recipes.has(name)) recipes.set(name, await load("profile", loaded.config.profiles[name], `profiles.${name}`, context));
    }
  }
  return recipes;
}

/** Construct fresh profile combinations from already-parsed profile recipes. */
async function buildProfiles(
  compiled: CompiledTest,
  combinations: readonly ProfileCombinationConfig[],
  recipes: ReadonlyMap<string, LoadedPlugin<"profile">>,
  context: JourneyPluginContext
): Promise<JourneyProfile[]> {
  const instances = new Map<string, JourneyProfile>();
  const profiles: JourneyProfile[] = [];
  for (const combination of combinations) {
    const children = new Map<string, JourneyProfile>();
    for (const [itemId, name] of Object.entries(combination.journeys)) {
      if (!instances.has(name)) instances.set(name, await recipes.get(name)!.create(undefined, context));
      children.set(itemId, instances.get(name)!);
    }
    const childFor = (operation: JourneyPlanOperation) => children.get(segmentOf(compiled, operation).id)!;
    profiles.push({
      id: combination.id,
      appliesTo: (operation, execution) => {
        const child = childFor(operation);
        return child.appliesTo?.(operation, { ...execution, profile: child }) ?? true;
      },
      async selectInputModality(operation, execution) {
        const child = childFor(operation);
        if (!child.selectInputModality) throw new Error(`Profile ${child.id} cannot select an input modality`);
        return { ...await child.selectInputModality(operation, { ...execution, profile: child }), profileId: combination.id };
      }
    });
  }
  return profiles;
}

/** Modality selection is resource-free; verify applicable combinations before any service starts. */
async function verifyProfiles(plan: JourneyPlan, profiles: readonly JourneyProfile[]): Promise<void> {
  for (const profile of profiles) {
    const preflight = { runId: "preflight", executionId: "preflight", plan, profile };
    let applicable = true;
    for (const operation of plan.operations) {
      if (!await profile.appliesTo!(operation, preflight)) { applicable = false; break; }
    }
    if (!applicable) continue;
    for (const operation of plan.operations) {
      if (operation.kind === "transition" && operation.activation.requiredInputModalityProfiles.length) {
        await profile.selectInputModality!(operation, preflight);
      }
    }
  }
}

async function assembleExecutors(
  testId: string,
  recipes: readonly ExecutorRecipe[],
  compiled: CompiledTest,
  values: ServiceValues,
  contextFor: ContextFactory,
  discovery?: SuiteDiscovery
): Promise<{ executor: JourneyExecutor; observers: JourneyObserverComponent[] }> {
  const executors = new Map<string, JourneyExecutor>();
  const observers: JourneyObserverComponent[] = [];
  for (const recipe of recipes) {
    const context = contextFor(recipe.operations, `tests.${testId}.executors.${recipe.name}`);
    const client = recipe.client ? await recipe.client.create(undefined, context) : undefined;
    const components: JourneyObserverComponent[] = [];
    for (const observer of recipe.observers) components.push(await observer.create(undefined, context));
    observers.push(...components);
    const dependencies = { client, observers: components.map((component) => component.observer), inputs: resolveInputs(recipe.definition.inputs, values) };
    executors.set(recipe.name, discovery
      ? await recipe.component.createDiscovery(dependencies, discoveryInput(testId, discovery), context)
      : await recipe.component.create(dependencies, context));
  }
  const executor = routedExecutor((operation) => executors.get(segmentOf(compiled, operation).executor)!);
  // Defense-in-depth after runtime construction: catches output-dependent or undeclared operation errors before test fixtures or sessions start.
  for (const operation of compiled.plan.operations) executor.describeOperation?.(operation);
  return { executor, observers };
}

/** A modeled effect is never skipped: a test whose plan declares effects needs an environment to verify them. */
function requireEffectVerifier(test: TestConfig, plan: JourneyPlan): void {
  const effects = declaredEffectIds(plan.operations);
  if (effects.length && !test.environment) {
    throw new Error(`tests.${test.id} declares effects ${effects.join(", ")} but has no environment to verify them`);
  }
}

export async function prepareTest(test: TestConfig, compiled: CompiledTest, input: PrepareInput): Promise<PreparedTest> {
  const { loaded, load, artifacts, discovery } = input;
  requireEffectVerifier(test, compiled.plan);
  const resolvedTimeoutMs = timeoutMs(interpolate(test.timeoutMs, loaded.env, `tests.${test.id}.timeoutMs`), 600_000, `tests.${test.id}.timeoutMs`);
  const contextFor = makeContextFactory(loaded, test.id, compiled, artifacts, discovery);

  const executorRecipes: ExecutorRecipe[] = [];
  for (const name of new Set(test.journeys.map((item) => item.executor))) {
    executorRecipes.push(await prepareExecutor(name, test, compiled, loaded, load, contextFor, discovery));
  }
  const profileContext = contextFor(compiled.plan.operations);
  const profileRecipes = await prepareProfiles(test.profiles, loaded, load, profileContext);
  await verifyProfiles(compiled.plan, await buildProfiles(compiled, test.profiles, profileRecipes, profileContext));
  const environmentRecipe = test.environment
    ? await load("environment", test.environment, `tests.${test.id}.environment`, contextFor(compiled.plan.operations))
    : undefined;
  const services = requiredServices(test, loaded);

  return Object.freeze({
    id: test.id, compiled, services, timeoutMs: resolvedTimeoutMs,
    validateInputs(contracts: ServiceContracts) {
      for (const recipe of executorRecipes) {
        validateInputs(recipe.component.plugin, recipe.definition.inputs, contracts, `executors.${recipe.name}`);
      }
    },
    async assemble(runtime: RuntimeAssemblyInput): Promise<AssembledTest> {
      const runtimeContextFor = makeContextFactory(loaded, test.id, compiled, runtime.artifacts, discovery, runtime.observations);
      const { executor, observers } = await assembleExecutors(test.id, executorRecipes, compiled, runtime.values, runtimeContextFor, discovery);
      const profiles = await buildProfiles(compiled, test.profiles, profileRecipes, runtimeContextFor(compiled.plan.operations, `tests.${test.id}.profiles`));
      const environment = environmentRecipe
        ? await environmentRecipe.create(undefined, runtimeContextFor(compiled.plan.operations, `tests.${test.id}.environment`))
        : undefined;
      return Object.freeze({
        id: test.id, plan: compiled.plan, compiled, executor, profiles, observers, artifacts: runtime.artifacts, services,
        ...(environment ? { environment } : {}),
        timeoutMs: resolvedTimeoutMs
      });
    }
  });
}
