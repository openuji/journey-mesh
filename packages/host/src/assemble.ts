import { timeoutMs, type Contract, type ExecutorDependencies, type ExecutorPlugin, type ClientPlugin, type JourneyArtifactStore, type JourneyObserverComponent, type JourneyPluginContext, type JourneyRunMode, type ExecutorObserverPlugin, type MaterialisingExecutor, type TransitionSelection } from "@journey-mesh/plugin";
import {
  declaredEffectIds, fallbackDecisions, routedExecutor, selectDeclaredDecision,
  type JourneyExecutor, type JourneyEnvironment, type JourneyPlan, type JourneyPlanOperation, type JourneyStep, type JourneyInputMode
} from "@journey-mesh/runner";
import { interpolate, type LoadedSuiteConfig } from "./config/load.js";
import { loadBoundServices, type LoadedService, type ServiceUsage } from "./services.js";
import type { RuntimeObservable } from "./runtime-observable.js";
import type { ExecutorConfig, InputModeConfig, TestConfig } from "./config/schema.js";
import { segmentOf, testPathOf, type CompiledTest, type Segment, type TestPath } from "./compile.js";
import { resolveInputs, validateInputs, type ServiceContracts, type ServiceValues } from "./inputs.js";
import { pluginContext, preflightArtifacts, type ContextInput } from "./plugins/context.js";
import type { ComponentOf, LoadedExecutor, LoadedExecutorObserver, LoadedPlugin, PluginLoader } from "./plugins/loader.js";
import { offeringMaterialisation, type MaterialisationRecord } from "./materialisation/record.js";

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

export type PreparedFixtures = Awaited<ReturnType<typeof prepareFixtures>>;
export type TestContextBase = Omit<ContextInput, "artifacts" | "steps">;
type PrepareInput = Readonly<{
  loaded: LoadedSuiteConfig; plugins: PluginLoader; artifacts: JourneyArtifactStore;
  /** Validates and returns the materialisation record against the test's loaded fixtures and executors, before selections run. */
  acceptMaterialisation?(loaded: Readonly<{ fixtures: PreparedFixtures; executors: readonly ExecutorRecipe[] }>): Promise<MaterialisationRecord>;
}>;
type ContextFactory = (steps: readonly JourneyStep[]) => JourneyPluginContext;
type RuntimeContextFactory = (steps: readonly JourneyStep[], componentPath: string, source?: string) => JourneyPluginContext;

export type ExecutorRecipe = Readonly<{
  name: string;
  definition: ExecutorConfig;
  steps: readonly JourneyStep[];
  component: LoadedExecutor;
  client?: LoadedPlugin<"client">;
}>;
type PreflightExecutorRecipe = ExecutorRecipe & Readonly<{ preflightClient?: unknown }>;
type ObservedExecutorRecipe = ExecutorRecipe & Readonly<{ observers: readonly LoadedExecutorObserver[] }>;

/** Shared plugin-context fields for every component of one test in one run mode. */
export const testContextBase = (test: TestConfig, segments: ReadonlyMap<string, Segment>, loaded: LoadedSuiteConfig, mode: JourneyRunMode): TestContextBase =>
  ({ configPath: loaded.path, env: loaded.env, testId: test.id, segments, mode });

/** Build a runtime plugin-context factory projecting `operations` and `requirements` from each component's ordered steps. */
function createTestRuntimeContext(
  common: TestContextBase, testId: string, createStore: (componentPath: string) => JourneyArtifactStore, observations?: RuntimeObservable
): RuntimeContextFactory {
  const prefix = `tests/${encodeURIComponent(testId)}`;
  return (steps, componentPath, source) => pluginContext({
    ...common, steps, artifacts: createStore(componentPath), componentId: `${prefix}/${componentPath}`,
    observations: source ? observations?.publisher(source) : undefined
  });
}

/** Load and create the suite's model compiler for preflight or materialisation. */
export async function loadSuiteModel(
  loaded: LoadedSuiteConfig, plugins: PluginLoader, mode?: JourneyRunMode, testId = "suite"
): Promise<ComponentOf<"model">> {
  const context = pluginContext({ configPath: loaded.path, env: loaded.env, testId, artifacts: preflightArtifacts, mode });
  return (await plugins.loadModel(loaded.config.model, "model", context)).create();
}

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

/** Preflight: materialisation must cover every journey of a test. */
export async function requireExecutorMaterialisation(test: TestConfig, { config }: LoadedSuiteConfig, plugins: PluginLoader): Promise<void> {
  for (const { executor } of test.journeys) {
    const { use } = config.executors[executor];
    if ((await plugins.resolve("executor", use, `executors.${executor}`)).materialisation) continue;
    const journeys = test.journeys.filter((item) => item.executor === executor).map((item) => item.id);
    throw new Error(`Test ${test.id}: journeys ${journeys.join(", ")} run on executor ${executor} (${use}), which has no materialisation mode`);
  }
}

/** Load the executors of a test in the order of its journeys, with their preflight clients. */
async function loadExecutors(
  test: TestConfig,
  path: TestPath,
  loaded: LoadedSuiteConfig,
  plugins: PluginLoader,
  contextFor: ContextFactory
): Promise<readonly PreflightExecutorRecipe[]> {
  const recipes: PreflightExecutorRecipe[] = [];
  for (const name of new Set(test.journeys.map((item) => item.executor))) {
    recipes.push(await loadExecutor(name, path, loaded, plugins, contextFor));
  }
  return recipes;
}

/** Single preflight pass: validate owned operations, requirements, and preflight selections before any service starts. */
export function validateExecutors(
  recipes: readonly PreflightExecutorRecipe[],
  path: Pick<TestPath, "segments">,
  selections: readonly TransitionSelection[]
): readonly ExecutorRecipe[] {
  return recipes.map(({ preflightClient, ...recipe }) => {
    const ownedSelections = Object.freeze(selections.filter((selection) => segmentOf(path, selection.operation).executor === recipe.name));
    recipe.component.validate({ client: preflightClient, selections: ownedSelections });
    return Object.freeze(recipe);
  });
}

/** Load fixtures and executors against an authoritative `TestPath` in one pass. */
async function loadTestComponents(
  test: TestConfig, path: TestPath, loaded: LoadedSuiteConfig, plugins: PluginLoader, mode: JourneyRunMode,
  artifacts: JourneyArtifactStore, plan?: JourneyPlan
) {
  const context = testContextBase(test, path.segments, loaded, mode);
  const contextFor: ContextFactory = (steps) => pluginContext({ ...context, steps, artifacts });
  const fixtures = await prepareFixtures(test, path, loaded, plugins, contextFor(path.steps), plan);
  const executors = await loadExecutors(test, path, loaded, plugins, contextFor);
  return { fixtures, executors, context, contextFor };
}

/** Load ordered services for a test and validate fixture and executor service inputs against their contracts. */
export async function bindTestServices(
  test: TestConfig, loaded: LoadedSuiteConfig, plugins: PluginLoader, fixtures: PreparedFixtures, executors: readonly ExecutorRecipe[], serviceCache?: Map<string, LoadedService>
): Promise<readonly LoadedService[]> {
  const { services, contracts } = await loadBoundServices(loaded, plugins, requiredServices(test, loaded), undefined, serviceCache);
  fixtures.validateInputs(contracts);
  validateExecutorInputs(executors, contracts);
  return services;
}

/** Load fixtures, executors, and ordered services against an authoritative `TestPath` and validate service inputs. */
export async function loadBoundTest(
  test: TestConfig, path: TestPath, loaded: LoadedSuiteConfig, plugins: PluginLoader, mode: JourneyRunMode,
  serviceCache?: Map<string, LoadedService>, plan?: JourneyPlan
) {
  const { fixtures, executors, context } = await loadTestComponents(test, path, loaded, plugins, mode, preflightArtifacts, plan);
  const services = await bindTestServices(test, loaded, plugins, fixtures, executors, serviceCache);
  return { fixtures, executors, services, context };
}

async function loadExecutor(
  name: string,
  path: TestPath,
  loaded: LoadedSuiteConfig,
  plugins: PluginLoader,
  contextFor: ContextFactory
): Promise<PreflightExecutorRecipe> {
  const steps = Object.freeze(path.steps.filter((step) => segmentOf(path, step).executor === name));
  const context = contextFor(steps);
  const definition = loaded.config.executors[name];
  const component = await plugins.loadExecutor(definition, `executors.${name}`, context, Object.keys(definition.inputs));
  const clientLabel = `executors.${name}.client`;
  const client = definition.client
    ? await plugins.load("client", definition.client, clientLabel, context, (plugin) => compatible(component.plugin, plugin, clientLabel))
    : undefined;
  const preflightClient = client
    ? validateCapability(await client.create(context), client.plugin.clientContract, component.plugin.clientContract!, clientLabel)
    : undefined;
  return Object.freeze({ name, definition, steps, component, ...(client ? { client } : {}), ...(preflightClient === undefined ? {} : { preflightClient }) });
}

async function prepareObservers({ name, definition, steps, component }: ExecutorRecipe, plugins: PluginLoader, contextFor: ContextFactory): Promise<readonly LoadedExecutorObserver[]> {
  const context = contextFor(steps);
  const observers: LoadedExecutorObserver[] = [];
  for (const [index, observer] of definition.observers.entries()) {
    const label = `executors.${name}.observers[${index}]`;
    observers.push(await plugins.loadExecutorObserver(observer, label, context, (plugin) => compatible(component.plugin, plugin, label)));
  }
  return Object.freeze(observers);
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
  path: Pick<TestPath, "segments">,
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
    const childFor = (step: JourneyStep) => children.get(segmentOf(path, step).id)!;
    const canSelectModalities = [...children.values()].every((child) => child.selectModalities !== undefined);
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
      },
      ...(canSelectModalities ? {
        selectModalities(operation, availableModalities, execution) {
          const child = childFor(operation);
          return child.selectModalities!(operation, availableModalities, { ...execution, inputMode: child });
        }
      } : {})
    });
  }
  return inputModes;
}

const preflightExecution = (inputMode: JourneyInputMode, plan?: JourneyPlan) => ({ runId: "preflight", executionId: "preflight", ...(plan ? { plan } : {}), inputMode });

async function applicableInputModes(steps: readonly JourneyStep[], inputModes: readonly JourneyInputMode[], plan?: JourneyPlan): Promise<readonly JourneyInputMode[]> {
  const applicable: JourneyInputMode[] = [];
  for (const inputMode of inputModes) {
    const preflight = preflightExecution(inputMode, plan);
    let applies = true;
    for (const step of steps) {
      if (!await inputMode.appliesTo!(step, preflight)) { applies = false; break; }
    }
    if (applies) applicable.push(inputMode);
  }
  return applicable;
}

/**
 * Modality selection is resource-free; verify that each choice is declared by the model before any service starts.
 * Returns the selections, and those a failure may continue with, against the original immutable plan operations for
 * each routed executor to validate in preflight.
 */
async function transitionSelections(plan: JourneyPlan, inputModes: readonly JourneyInputMode[]): Promise<readonly TransitionSelection[]> {
  const selections: TransitionSelection[] = [];
  for (const inputMode of inputModes) {
    const preflight = preflightExecution(inputMode, plan);
    for (const operation of plan.operations) {
      if (operation.kind !== "transition") continue;
      const decision = await selectDeclaredDecision(operation, preflight);
      if (!decision) continue;
      for (const each of [decision, ...fallbackDecisions(operation, decision)]) selections.push(Object.freeze({ operation, decision: each }));
    }
  }
  return selections;
}

function validateExecutorInputs(recipes: readonly ExecutorRecipe[], contracts: ServiceContracts): void {
  for (const { name, component, definition } of recipes) validateInputs(component.plugin, definition.inputs, contracts, `executors.${name}`);
}

/** Shared executor dependency wiring and role-context layout for both normal execution and materialisation. */
async function buildExecutorMap<R extends ExecutorRecipe, E>(
  recipes: readonly R[], values: ServiceValues, contextFor: RuntimeContextFactory,
  sourceFor: (recipe: R) => string | undefined,
  create: (recipe: R, dependencies: Pick<ExecutorDependencies, "client" | "inputs">, contextForRole: (role: string) => JourneyPluginContext) => Promise<E>
): Promise<Map<string, E>> {
  const executors = new Map<string, E>();
  for (const [index, recipe] of recipes.entries()) {
    const label = `executors.${recipe.name}`;
    const source = sourceFor(recipe);
    const contextForRole = (role: string) => contextFor(recipe.steps, `executors/${index}/${role}`, source);
    const dependencies: Pick<ExecutorDependencies, "client" | "inputs"> = {
      client: recipe.client
        ? validateCapability(await recipe.client.create(contextForRole("client")), recipe.client.plugin.clientContract, recipe.component.plugin.clientContract!, `${label}.client`)
        : undefined,
      inputs: resolveInputs(recipe.definition.inputs, values, recipe.component.plugin, label)
    };
    executors.set(recipe.name, await create(recipe, dependencies, contextForRole));
  }
  return executors;
}

/** Construct fresh materialising executors and environment for one test using the same role-context wiring as normal runs. */
export async function assembleMaterialisingTest(
  input: Readonly<{ test: TestConfig; steps: readonly JourneyStep[]; executors: readonly ExecutorRecipe[]; fixtures: PreparedFixtures; context: TestContextBase }>,
  runtime: Pick<RuntimeAssemblyInput, "createStore" | "values" | "usage">
): Promise<Readonly<{ executors: Map<string, MaterialisingExecutor>; environment?: JourneyEnvironment }>> {
  const contextFor = createTestRuntimeContext(input.context, input.test.id, runtime.createStore);
  const executors = await buildExecutorMap(input.executors, runtime.values, contextFor, () => undefined, (recipe, provided, contextForRole) =>
    recipe.component.materialisation!.create({ ...provided, observers: [] }, contextForRole("executor")));
  const environment = await input.fixtures.createEnvironment(runtime.values, runtime.usage, () => contextFor(input.steps, "environment"));
  return { executors, environment };
}

async function assembleExecutors(
  testId: string,
  recipes: readonly ObservedExecutorRecipe[],
  compiled: CompiledTest,
  values: ServiceValues,
  contextFor: RuntimeContextFactory
): Promise<{ executor: JourneyExecutor; observers: JourneyObserverComponent[] }> {
  const observers: JourneyObserverComponent[] = [];
  const executors = await buildExecutorMap(recipes, values, contextFor, (recipe) => `tests.${testId}.executors.${recipe.name}`, async (recipe, provided, contextForRole) => {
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
    return recipe.component.create({ ...provided, observers: components.map((component) => component.observer) }, contextForRole("executor"));
  });
  const executor = routedExecutor((operation) => executors.get(segmentOf(compiled, operation).executor)!);
  // Defense-in-depth after runtime construction: catches output-dependent or undeclared operation errors before test fixtures or sessions start.
  for (const operation of compiled.plan.operations) executor.describeOperation?.(operation);
  return { executor, observers };
}

/** Preflight: every check in the plan must be claimed by exactly one observer of its segment's executor. */
function resolveCheckObservers(
  test: TestConfig,
  compiled: CompiledTest,
  recipes: readonly ObservedExecutorRecipe[]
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
function requireEffectVerifier(test: TestConfig, steps: readonly JourneyStep[]): void {
  const effects = declaredEffectIds(steps);
  if (effects.length && !test.environment) {
    throw new Error(`tests.${test.id} declares effects ${effects.join(", ")} but has no environment to verify them`);
  }
}

export const testTimeoutMs = (test: TestConfig, { env }: LoadedSuiteConfig): number =>
  timeoutMs(interpolate(test.timeoutMs, env, `tests.${test.id}.timeoutMs`), 600_000, `tests.${test.id}.timeoutMs`);

export async function prepareTest(test: TestConfig, compiled: CompiledTest, input: PrepareInput): Promise<PreparedTest> {
  if (compiled.plan.operations.some((op) => (op as { kind: string }).kind === "required-movement")) {
    throw new Error(`tests.${test.id}: unresolved interaction requirements cannot enter normal execution`);
  }
  const { loaded, plugins, artifacts, acceptMaterialisation } = input;
  const resolvedTimeoutMs = testTimeoutMs(test, loaded);
  const { fixtures, executors: loadedExecutors, context: common, contextFor } = await loadTestComponents(
    test, testPathOf(compiled), loaded, plugins, "test", artifacts, compiled.plan
  );
  const { selectorRecipes } = fixtures;
  const materialisation = acceptMaterialisation ? await acceptMaterialisation({ fixtures, executors: loadedExecutors }) : undefined;
  const offering = (inputModes: readonly JourneyInputMode[]) => materialisation ? offeringMaterialisation(inputModes, materialisation) : inputModes;
  const selections = await transitionSelections(compiled.plan, offering(fixtures.applicable));
  const executorRecipes: ObservedExecutorRecipe[] = [];
  for (const recipe of validateExecutors(loadedExecutors, compiled, selections)) {
    executorRecipes.push({ ...recipe, observers: await prepareObservers(recipe, plugins, contextFor) });
  }
  const checkObservers = resolveCheckObservers(test, compiled, executorRecipes);
  const services = requiredServices(test, loaded);

  return Object.freeze({
    id: test.id, compiled, services, timeoutMs: resolvedTimeoutMs,
    validateInputs(contracts: ServiceContracts) {
      fixtures.validateInputs(contracts);
      validateExecutorInputs(executorRecipes, contracts);
    },
    async assemble(runtime: RuntimeAssemblyInput): Promise<AssembledTest> {
      const stores: JourneyArtifactStore[] = [];
      const runtimeContextFor = createTestRuntimeContext(common, test.id, (componentPath) => {
        const store = runtime.createStore(componentPath);
        stores.push(store);
        return store;
      }, runtime.observations);
      const { executor, observers } = await assembleExecutors(test.id, executorRecipes, compiled, runtime.values, runtimeContextFor);
      const inputModes = offering(await buildInputModes(compiled, test.inputModes, selectorRecipes, (mode, journey) =>
        runtimeContextFor(compiled.plan.operations, `input-modes/${mode}/journeys/${journey}`, `tests.${test.id}.inputModes`)));
      const environment = await fixtures.createEnvironment(runtime.values, runtime.usage, () =>
        runtimeContextFor(compiled.plan.operations, "environment", `tests.${test.id}.environment`));
      return Object.freeze({
        id: test.id, plan: compiled.plan, compiled, executor, inputModes, observers, checkObservers, services,
        evidenceFiles: () => stores.flatMap((store) => store.files),
        ...(environment ? { environment } : {}),
        timeoutMs: resolvedTimeoutMs
      });
    }
  });
}

/** Shared, effect-free fixture and modality preparation for automated, materialisation and manual executions. */
export async function prepareFixtures(
  test: TestConfig, path: TestPath, loaded: LoadedSuiteConfig, plugins: PluginLoader, context: JourneyPluginContext, plan?: JourneyPlan
) {
  requireEffectVerifier(test, path.steps);
  const selectorRecipes = await prepareModalitySelectors(test.inputModes, loaded, plugins, context);
  const modes = await buildInputModes(path, test.inputModes, selectorRecipes, () => context);
  const applicable = await applicableInputModes(path.steps, modes, plan);
  const label = `tests.${test.id}.environment`;
  const refs = test.environment?.inputs ?? {};
  const environmentRecipe = test.environment
    ? await plugins.loadEnvironment(test.environment, label, context, Object.keys(refs))
    : undefined;
  return {
    selectorRecipes, applicable, environment: environmentRecipe,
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
