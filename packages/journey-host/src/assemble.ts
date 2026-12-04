import { assertContract, timeoutMs, type Contract, type ExecutorPlugin, type ClientPlugin, type JourneyArtifactStore, type JourneyObserverComponent, type JourneyPluginContext, type ExecutorObserverPlugin } from "@openuji/journey-plugin";
import { declaredEffectIds, routedExecutor, type JourneyExecutor, type JourneyEnvironment, type JourneyPlan, type JourneyPlanOperation, type JourneyInputMode } from "@openuji/journey-runner";
import { interpolate, type LoadedSuiteConfig } from "./config/load.js";
import type { RuntimeObservable } from "./runtime-observable.js";
import type { ExecutorConfig, InputModeConfig, TestConfig } from "./config/schema.js";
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
  inputModes: readonly JourneyInputMode[];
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

function validateCapability<T>(
  value: T,
  producerContract: Contract<unknown>,
  consumerContract: Contract<unknown>,
  label: string
): T {
  const producer = assertContract(producerContract, label);
  const consumer = assertContract(consumerContract, label);
  try {
    const parsed = producer.parse(value);
    return (consumer === producer ? parsed : consumer.parse(parsed)) as T;
  } catch (error) {
    throw new Error(`${label} failed contract ${consumer.id}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

function compatible(executor: ExecutorPlugin, child: ClientPlugin | ExecutorObserverPlugin, label: string): void {
  if (child.kind === "client") {
    if (!executor.clientContract) throw new Error(`${label} cannot be used because the executor declares no client contract`);
    const childContract = assertContract(child.clientContract, `${label}.clientContract`);
    const executorContract = assertContract(executor.clientContract, `executor.clientContract`);
    if (childContract.id !== executorContract.id) {
      throw new Error(`${label} client contract ${childContract.id} is incompatible with ${executorContract.id}`);
    }
    return;
  }
  const childContract = assertContract(child.observationContract, `${label}.observationContract`);
  const executorContract = assertContract(executor.observationContract, `executor.observationContract`);
  if (childContract.id !== executorContract.id) {
    throw new Error(`${label} observation contract ${childContract.id} is incompatible with executor observation contract ${executorContract.id}`);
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
  const preflightClient = client
    ? validateCapability(await client.create(undefined, context), client.plugin.clientContract, component.plugin.clientContract!, clientLabel)
    : undefined;
  component.validate(preflightClient);
  const observers: LoadedPlugin<"executor-observer">[] = [];
  if (!discovery) {
    for (const [index, observer] of definition.observers.entries()) {
      const label = `executors.${name}.observers[${index}]`;
      observers.push(await load("executor-observer", observer, label, context, (plugin) => compatible(component.plugin, plugin, label)));
    }
  }
  return Object.freeze({ name, definition, operations, component, ...(client ? { client } : {}), observers: Object.freeze(observers) });
}

async function prepareModalitySelectors(
  combinations: readonly InputModeConfig[],
  loaded: LoadedSuiteConfig,
  load: PluginLoader,
  context: JourneyPluginContext
): Promise<ReadonlyMap<string, LoadedPlugin<"modality-selector">>> {
  const recipes = new Map<string, LoadedPlugin<"modality-selector">>();
  for (const combination of combinations) {
    for (const name of Object.values(combination.journeys)) {
      if (!recipes.has(name)) recipes.set(name, await load("modality-selector", loaded.config.modalitySelectors[name], `modalitySelectors.${name}`, context));
    }
  }
  return recipes;
}

/** Construct fresh input modes from already-parsed modality selector recipes, isolating each assignment. */
async function buildInputModes(
  compiled: CompiledTest,
  combinations: readonly InputModeConfig[],
  recipes: ReadonlyMap<string, LoadedPlugin<"modality-selector">>,
  context: JourneyPluginContext
): Promise<JourneyInputMode[]> {
  const inputModes: JourneyInputMode[] = [];
  for (const combination of combinations) {
    const children = new Map<string, JourneyInputMode>();
    for (const [itemId, name] of Object.entries(combination.journeys)) {
      children.set(itemId, await recipes.get(name)!.create(undefined, context));
    }
    const childFor = (operation: JourneyPlanOperation) => children.get(segmentOf(compiled, operation).id)!;
    inputModes.push({
      id: combination.id,
      appliesTo: (operation, execution) => {
        const child = childFor(operation);
        return child.appliesTo?.(operation, { ...execution, inputMode: child }) ?? true;
      },
      async selectInputModality(operation, execution) {
        const child = childFor(operation);
        if (!child.selectInputModality) throw new Error(`Modality selector ${child.id} cannot select an input modality`);
        return { ...await child.selectInputModality(operation, { ...execution, inputMode: child }), inputModeId: combination.id };
      }
    });
  }
  return inputModes;
}

/** Modality selection is resource-free; verify applicable combinations before any service starts. */
async function verifyInputModes(plan: JourneyPlan, inputModes: readonly JourneyInputMode[]): Promise<void> {
  for (const inputMode of inputModes) {
    const preflight = { runId: "preflight", executionId: "preflight", plan, inputMode };
    let applicable = true;
    for (const operation of plan.operations) {
      if (!await inputMode.appliesTo!(operation, preflight)) { applicable = false; break; }
    }
    if (!applicable) continue;
    for (const operation of plan.operations) {
      if (operation.kind === "transition" && operation.activation.requiredInputModalityProfiles.length) {
        await inputMode.selectInputModality!(operation, preflight);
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
    const client = recipe.client
      ? validateCapability(
        await recipe.client.create(undefined, context),
        recipe.client.plugin.clientContract,
        recipe.component.plugin.clientContract!,
        `executors.${recipe.name}.client`
      )
      : undefined;
    const components: JourneyObserverComponent[] = [];
    for (const [index, observer] of recipe.observers.entries()) {
      const created = await observer.create(undefined, context);
      const validObserver = validateCapability(
        created.observer,
        observer.plugin.observationContract,
        recipe.component.plugin.observationContract,
        `executors.${recipe.name}.observers[${index}]`
      );
      components.push(validObserver === created.observer ? created : { observer: validObserver, output: (input) => created.output(input) });
    }
    observers.push(...components);
    const dependencies = {
      client,
      observers: components.map((component) => component.observer),
      inputs: resolveInputs(recipe.component.plugin, recipe.definition.inputs, values, `executors.${recipe.name}`)
    };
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
  const selectorContext = contextFor(compiled.plan.operations);
  const selectorRecipes = await prepareModalitySelectors(test.inputModes, loaded, load, selectorContext);
  await verifyInputModes(compiled.plan, await buildInputModes(compiled, test.inputModes, selectorRecipes, selectorContext));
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
      const inputModes = await buildInputModes(compiled, test.inputModes, selectorRecipes, runtimeContextFor(compiled.plan.operations, `tests.${test.id}.inputModes`));
      const environment = environmentRecipe
        ? await environmentRecipe.create(undefined, runtimeContextFor(compiled.plan.operations, `tests.${test.id}.environment`))
        : undefined;
      return Object.freeze({
        id: test.id, plan: compiled.plan, compiled, executor, inputModes, observers, artifacts: runtime.artifacts, services,
        ...(environment ? { environment } : {}),
        timeoutMs: resolvedTimeoutMs
      });
    }
  });
}
