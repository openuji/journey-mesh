import { immutableJourneyPlan } from "@journey-mesh/execution-model";
import { timeoutMs, type Contract, type ExecutorPlugin, type ClientPlugin, type JourneyArtifactStore, type JourneyObserverComponent, type JourneyPluginContext, type ExecutorObserverPlugin, type TransitionSelection } from "@journey-mesh/plugin";
import {
  assertScopedFocusSupport, declaredEffectIds, declaredInputModalityDecision, routedExecutor,
  type JourneyExecutor, type JourneyEnvironment, type JourneyPlan, type JourneyPlanOperation, type JourneyInputMode
} from "@journey-mesh/runner";
import { interpolate, type LoadedSuiteConfig } from "./config/load.js";
import type { ServiceUsage } from "./services.js";
import type { RuntimeObservable } from "./runtime-observable.js";
import type { ExecutorConfig, InputModeConfig, TestConfig } from "./config/schema.js";
import { segmentOf, type CompiledTest } from "./compile.js";
import { resolveInputs, validateInputs, type ServiceContracts, type ServiceValues } from "./inputs.js";
import { discoveryInput, undiscoverableExecutor, type SuiteDiscovery } from "./discovery.js";
import { pluginContext } from "./plugins/context.js";
import type { LoadedExecutor, LoadedExecutorObserver, LoadedPlugin, PluginLoader } from "./plugins/loader.js";

/** Preflight assignment of one plan check to its single responsible observer in `AssembledTest.observers`. */
export type CheckObserverAssignment = Readonly<{ index: number; label: string }>;

/** Everything needed to execute one test. Constructing it allocates no automation resources. */
export type AssembledTest = Readonly<{
  id: string;
  plan: JourneyPlan;
  compiled: CompiledTest;
  executor: JourneyExecutor;
  inputModes: readonly JourneyInputMode[];
  environment?: JourneyEnvironment;
  observers: readonly JourneyObserverComponent[];
  /** Responsible observer index and config label for each check in `plan.checks`. */
  checkObservers: ReadonlyMap<string, CheckObserverAssignment>;
  /** Listed fixtures and services bound to the environment or an executor. */
  services: readonly string[];
  evidenceFiles(): JourneyArtifactStore["files"];
  timeoutMs: number;
}>;

export type RuntimeAssemblyInput = Readonly<{
  createStore(componentPath: string): JourneyArtifactStore;
  values: ServiceValues;
  usage: ServiceUsage;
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

type PrepareInput = Readonly<{ loaded: LoadedSuiteConfig; plugins: PluginLoader; artifacts: JourneyArtifactStore; discovery?: SuiteDiscovery }>;
type ContextFactory = (operations: readonly JourneyPlanOperation[]) => JourneyPluginContext;
type RuntimeContextFactory = (operations: readonly JourneyPlanOperation[], componentPath: string, source: string) => JourneyPluginContext;

type ExecutorRecipe = Readonly<{
  name: string;
  definition: ExecutorConfig;
  operations: readonly JourneyPlanOperation[];
  component: LoadedExecutor;
  client?: LoadedPlugin<"client">;
  observers: readonly LoadedExecutorObserver[];
}>;

const modeOf = (discovery: SuiteDiscovery | undefined) => discovery ? "discovery" as const : "test" as const;

function validateCapability<T>(
  value: T,
  producerContract: Contract<unknown>,
  consumerContract: Contract<unknown>,
  label: string
): T {
  let current: unknown = value;
  try {
    if (producerContract.parse) current = producerContract.parse(current);
    if (consumerContract.parse && consumerContract.parse !== producerContract.parse) current = consumerContract.parse(current);
    return current as T;
  } catch (error) {
    throw new Error(`${label} failed contract ${consumerContract.id}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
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

function environmentServices(test: TestConfig): readonly string[] {
  const inputs = Object.values(test.environment?.inputs ?? {}).map((ref) => ref.service);
  const dependencies = test.environment?.dependsOn ?? test.services;
  return [...new Set([...dependencies, ...inputs])];
}

export function fixtureServices(test: TestConfig): readonly string[] {
  return [...new Set([...test.services, ...environmentServices(test)])];
}

function requiredServices(test: TestConfig, loaded: LoadedSuiteConfig): readonly string[] {
  const fromInputs = test.journeys.flatMap((item) => Object.values(loaded.config.executors[item.executor].inputs).map((ref) => ref.service));
  return Object.freeze([...new Set([...fixtureServices(test), ...fromInputs])]);
}

async function prepareExecutor(
  name: string,
  test: TestConfig,
  compiled: CompiledTest,
  selections: readonly TransitionSelection[],
  loaded: LoadedSuiteConfig,
  plugins: PluginLoader,
  contextFor: ContextFactory,
  discovery?: SuiteDiscovery
): Promise<ExecutorRecipe> {
  const ownedBy = (operation: JourneyPlanOperation) => segmentOf(compiled, operation).executor === name;
  const operations = Object.freeze(compiled.plan.operations.filter(ownedBy));
  const context = contextFor(operations);
  const definition = loaded.config.executors[name];
  const component = await plugins.loadExecutor(definition, `executors.${name}`, context, Object.keys(definition.inputs));
  // Rejected before any service starts: discovery never runs part of a test unchanged.
  if (discovery && !component.plugin.discovery) throw undiscoverableExecutor(test, name, definition.use);
  const clientLabel = `executors.${name}.client`;
  const client = definition.client
    ? await plugins.load("client", definition.client, clientLabel, context, (plugin) => compatible(component.plugin, plugin, clientLabel))
    : undefined;
  const preflightClient = client
    ? validateCapability(await client.create(context), client.plugin.clientContract, component.plugin.clientContract!, clientLabel)
    : undefined;
  const ownedSelections = Object.freeze(selections.filter((selection) => ownedBy(selection.operation)));
  // Single preflight pass: validate owned operations and every preflight decision before any service starts.
  for (const operation of operations) assertScopedFocusSupport(operation, component.plugin);
  component.validate({ client: preflightClient, selections: ownedSelections });
  const observers: LoadedExecutorObserver[] = [];
  if (!discovery) {
    for (const [index, observer] of definition.observers.entries()) {
      const label = `executors.${name}.observers[${index}]`;
      observers.push(await plugins.loadExecutorObserver(observer, label, context, (plugin) => compatible(component.plugin, plugin, label)));
    }
  }
  return Object.freeze({ name, definition, operations, component, ...(client ? { client } : {}), observers: Object.freeze(observers) });
}

async function prepareModalitySelectors(
  combinations: readonly InputModeConfig[],
  loaded: LoadedSuiteConfig,
  plugins: PluginLoader,
  context: JourneyPluginContext
): Promise<ReadonlyMap<string, LoadedPlugin<"modality-selector">>> {
  const recipes = new Map<string, LoadedPlugin<"modality-selector">>();
  for (const combination of combinations) {
    for (const name of Object.values(combination.journeys)) {
      if (!recipes.has(name)) recipes.set(name, await plugins.load("modality-selector", loaded.config.modalitySelectors[name], `modalitySelectors.${name}`, context));
    }
  }
  return recipes;
}

/** Construct fresh input modes from already-parsed modality selector recipes, isolating each assignment. */
async function buildInputModes(
  compiled: CompiledTest,
  combinations: readonly InputModeConfig[],
  recipes: ReadonlyMap<string, LoadedPlugin<"modality-selector">>,
  contextFor: (modeIndex: number, journeyIndex: number) => JourneyPluginContext
): Promise<JourneyInputMode[]> {
  const inputModes: JourneyInputMode[] = [];
  for (const [modeIndex, combination] of combinations.entries()) {
    const children = new Map<string, JourneyInputMode>();
    for (const [journeyIndex, [itemId, name]] of Object.entries(combination.journeys).entries()) {
      children.set(itemId, await recipes.get(name)!.create(contextFor(modeIndex, journeyIndex)));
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

/**
 * Modality selection is resource-free; verify applicable combinations, and that each choice is declared by the model,
 * before any service starts. Returns the applicable modes and canonical selections against the original immutable
 * plan operations for each routed executor to validate in preflight.
 */
async function verifyInputModes(plan: JourneyPlan, inputModes: readonly JourneyInputMode[]): Promise<{ applicable: JourneyInputMode[]; selections: TransitionSelection[] }> {
  const applicableModes: JourneyInputMode[] = [];
  const selections: TransitionSelection[] = [];
  for (const inputMode of inputModes) {
    const preflight = { runId: "preflight", executionId: "preflight", plan, inputMode };
    let applicable = true;
    for (const operation of plan.operations) {
      if (!await inputMode.appliesTo!(operation, preflight)) { applicable = false; break; }
    }
    if (!applicable) continue;
    applicableModes.push(inputMode);
    for (const operation of plan.operations) {
      if (operation.kind !== "transition" || operation.interaction.kind !== "input") continue;
      const decision = declaredInputModalityDecision(operation, await inputMode.selectInputModality!(operation, preflight), inputMode.id);
      selections.push(Object.freeze({ operation, decision }));
    }
  }
  return { applicable: applicableModes, selections };
}

async function assembleExecutors(
  testId: string,
  recipes: readonly ExecutorRecipe[],
  compiled: CompiledTest,
  values: ServiceValues,
  contextFor: RuntimeContextFactory,
  discovery?: SuiteDiscovery
): Promise<{ executor: JourneyExecutor; observers: JourneyObserverComponent[] }> {
  const executors = new Map<string, JourneyExecutor>();
  const observers: JourneyObserverComponent[] = [];
  for (const [executorIndex, recipe] of recipes.entries()) {
    const source = `tests.${testId}.executors.${recipe.name}`;
    const contextForRole = (role: string) => contextFor(recipe.operations, `executors/${executorIndex}/${role}`, source);
    const context = contextForRole("executor");
    const client = recipe.client
      ? validateCapability(
        await recipe.client.create(contextForRole("client")),
        recipe.client.plugin.clientContract,
        recipe.component.plugin.clientContract!,
        `executors.${recipe.name}.client`
      )
      : undefined;
    const components: JourneyObserverComponent[] = [];
    for (const [index, observer] of recipe.observers.entries()) {
      const created = await observer.create(contextForRole(`observers/${index}`));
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
      inputs: resolveInputs(recipe.definition.inputs, values, recipe.component.plugin, `executors.${recipe.name}`)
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

/** A discovery run omits executor observers, so its execution plan omits checks rather than claiming verification. */
function withoutChecks(plan: JourneyPlan): JourneyPlan {
  if (!plan.checks?.length) return plan;
  const { checks: _omitted, ...without } = plan;
  return immutableJourneyPlan<JourneyPlan>(without);
}

/** Preflight: every check in the plan must be claimed by exactly one observer of its segment's executor. */
function resolveCheckObservers(
  test: TestConfig,
  compiled: CompiledTest,
  recipes: readonly ExecutorRecipe[]
): ReadonlyMap<string, CheckObserverAssignment> {
  const assignments = new Map<string, CheckObserverAssignment>();
  const checks = compiled.plan.checks ?? [];
  if (!checks.length) return assignments;
  const operations = new Map(compiled.plan.operations.map((op) => [op.id, op]));
  const observersByExecutor = new Map<string, readonly { index: number; observer: LoadedExecutorObserver }[]>();
  let offset = 0;
  for (const recipe of recipes) {
    observersByExecutor.set(recipe.name, recipe.observers.map((observer, index) => ({ index: offset + index, observer })));
    offset += recipe.observers.length;
  }
  for (const check of checks) {
    const executorName = segmentOf(compiled, operations.get(check.at)!).executor;
    const matches = observersByExecutor.get(executorName)!.filter(({ observer }) => observer.verifiedChecks.has(check.kind));
    if (matches.length === 0) {
      throw new Error(`tests.${test.id}: no observer on executor ${executorName} verifies plan check ${check.id} (${check.kind})`);
    }
    if (matches.length > 1) {
      throw new Error(`tests.${test.id}: multiple observers on executor ${executorName} verify plan check ${check.id} (${check.kind}): ${matches.map((m) => m.observer.label).join(", ")}`);
    }
    assignments.set(check.id, Object.freeze({ index: matches[0]!.index, label: matches[0]!.observer.label }));
  }
  return assignments;
}

/** A modeled effect is never skipped: a test whose plan declares effects needs an environment to verify them. */
function requireEffectVerifier(test: TestConfig, plan: JourneyPlan): void {
  const effects = declaredEffectIds(plan.operations);
  if (effects.length && !test.environment) {
    throw new Error(`tests.${test.id} declares effects ${effects.join(", ")} but has no environment to verify them`);
  }
}

export async function prepareTest(test: TestConfig, compiled: CompiledTest, input: PrepareInput): Promise<PreparedTest> {
  const { loaded, plugins, artifacts, discovery } = input;
  const resolvedTimeoutMs = timeoutMs(interpolate(test.timeoutMs, loaded.env, `tests.${test.id}.timeoutMs`), 600_000, `tests.${test.id}.timeoutMs`);
  const common = { configPath: loaded.path, env: loaded.env, testId: test.id, segments: compiled.segments, mode: modeOf(discovery) };
  const contextFor: ContextFactory = (operations) => pluginContext({ ...common, operations, artifacts });

  // Selection comes first: executors validate the materializations it selects. Both are resource-free.
  const fixtures = await prepareFixtures(test, compiled, loaded, plugins, contextFor(compiled.plan.operations));
  const { selectorRecipes } = fixtures;
  const executorRecipes: ExecutorRecipe[] = [];
  for (const name of new Set(test.journeys.map((item) => item.executor))) {
    executorRecipes.push(await prepareExecutor(name, test, compiled, fixtures.selections, loaded, plugins, contextFor, discovery));
  }
  const checkObservers = discovery ? new Map<string, CheckObserverAssignment>() : resolveCheckObservers(test, compiled, executorRecipes);
  const executionPlan = discovery ? withoutChecks(compiled.plan) : compiled.plan;
  const services = requiredServices(test, loaded);

  return Object.freeze({
    id: test.id, compiled, services, timeoutMs: resolvedTimeoutMs,
    validateInputs(contracts: ServiceContracts) {
      fixtures.validateInputs(contracts);
      for (const recipe of executorRecipes) {
        validateInputs(recipe.component.plugin, recipe.definition.inputs, contracts, `executors.${recipe.name}`);
      }
    },
    async assemble(runtime: RuntimeAssemblyInput): Promise<AssembledTest> {
      const stores: JourneyArtifactStore[] = [];
      const runtimeContextFor: RuntimeContextFactory = (operations, componentPath, source) => {
        const artifacts = runtime.createStore(componentPath);
        stores.push(artifacts);
        return pluginContext({ ...common, operations, artifacts, componentId: `tests/${encodeURIComponent(test.id)}/${componentPath}`,
          observations: runtime.observations?.publisher(source) });
      };
      const { executor, observers } = await assembleExecutors(test.id, executorRecipes, compiled, runtime.values, runtimeContextFor, discovery);
      const inputModes = await buildInputModes(compiled, test.inputModes, selectorRecipes, (mode, journey) =>
        runtimeContextFor(compiled.plan.operations, `input-modes/${mode}/journeys/${journey}`, `tests.${test.id}.inputModes`));
      const environment = await fixtures.createEnvironment(runtime.values, runtime.usage, () =>
        runtimeContextFor(compiled.plan.operations, "environment", `tests.${test.id}.environment`));
      return Object.freeze({
        id: test.id, plan: executionPlan, compiled, executor, inputModes, observers, checkObservers, services,
        evidenceFiles: () => stores.flatMap((store) => store.files),
        ...(environment ? { environment } : {}),
        timeoutMs: resolvedTimeoutMs
      });
    }
  });
}

/** Shared, effect-free fixture and modality preparation for automated and manual executions. */
export async function prepareFixtures(test: TestConfig, compiled: CompiledTest, loaded: LoadedSuiteConfig, plugins: PluginLoader, context: JourneyPluginContext) {
  requireEffectVerifier(test, compiled.plan);
  const selectorRecipes = await prepareModalitySelectors(test.inputModes, loaded, plugins, context);
  const modes = await buildInputModes(compiled, test.inputModes, selectorRecipes, () => context);
  const { applicable, selections } = await verifyInputModes(compiled.plan, modes);
  const label = `tests.${test.id}.environment`;
  const refs = test.environment?.inputs ?? {};
  const environmentRecipe = test.environment
    ? await plugins.loadEnvironment(test.environment, label, context, Object.keys(refs))
    : undefined;
  return {
    selectorRecipes, applicable, selections,
    async createEnvironment(values: ServiceValues, usage: ServiceUsage, contextForEnvironment: () => JourneyPluginContext) {
      if (!environmentRecipe) return;
      const dependencies = environmentServices(test);
      const inputs = resolveInputs(refs, values, environmentRecipe.plugin, label);
      const environment = await usage.during("environment creation", dependencies, () => environmentRecipe.create({ inputs }, contextForEnvironment()));
      return usage.environment(environment, dependencies);
    },
    validateInputs(contracts: ServiceContracts) {
      if (environmentRecipe) validateInputs(environmentRecipe.plugin, refs, contracts, label);
    }
  };
}
