import { normalize } from "node:path";
import { knownOptions, optionalString, optionsObject, requiredString, stringArray, timeoutMs, type ResolverSelection } from "@journey-mesh/plugin";
import { JourneyConfigError } from "./errors.js";

/** A plugin reference. `use` and `options` may contain `${VAR}` and are interpolated only when selected. */
export type ComponentConfig = Readonly<{ use: string; options: Readonly<Record<string, unknown>> }>;
/** A reference to a named output in the suite dependency graph. */
export type ServiceOutputRef = Readonly<{ service: string; output: string }>;
/** `inputs` bind service outputs; a test using the executor also starts those services. */
export type ExecutorConfig = ComponentConfig & Readonly<{
  client?: ComponentConfig; observers: readonly ComponentConfig[]; inputs: Readonly<Record<string, ServiceOutputRef>>;
}>;
export type ServiceConfig = ComponentConfig & Readonly<{ dependsOn: readonly string[]; inputs: Readonly<Record<string, ServiceOutputRef>> }>;
/** A model extension, named by `id` within the model; what it adds is defined by the model's extension contract. */
export type ModelExtensionConfig = ComponentConfig & Readonly<{ id: string }>;
export type ModelConfig = ComponentConfig & Readonly<{ extensions: readonly ModelExtensionConfig[] }>;
function outputRef(value: unknown, label: string): ServiceOutputRef {
  const item = optionsObject(value, label);
  knownOptions(item, ["service", "output"]);
  return { service: requiredString(item.service, `${label}.service`), output: requiredString(item.output, `${label}.output`) };
}
export type EnvFileConfig = Readonly<{ path?: string; env?: string; optional?: boolean }>;
export type JourneyItemConfig = Readonly<{
  id: string; source: string; select: string; executor: string;
  /** The model's resolver for this item and its named policies; omitted, the model's default. Never a path. */
  resolver?: ResolverSelection;
  /** Check providers by `<extension id>/<name>` to run against this item's resolved path. */
  checks?: readonly string[];
  /** Stable names for model operations, e.g. `goal: urn:transition:…`, referenced as `<id>.<name>`. */
  operations: Readonly<Record<string, string>>;
}>;
/** One execution of a test: which modality selector drives each journey item. */
export type InputModeConfig = Readonly<{ id: string; journeys: Readonly<Record<string, string>> }>;
export type TestConfig = Readonly<{
  id: string;
  journeys: readonly JourneyItemConfig[];
  inputModes: readonly InputModeConfig[];
  environment?: ComponentConfig & Readonly<{
    /** Additional fixture dependencies. Defaults to the test's listed services. */
    dependsOn?: readonly string[];
    inputs: Readonly<Record<string, ServiceOutputRef>>;
  }>;
  timeoutMs?: number | string;
  services: readonly string[];
  /**
   * The document that `journey-mesh materialise` generates and the test performs, relative to the configuration.
   * Without it the steps are those that the model documents declare themselves.
   */
  materialisation?: string;
}>;
export type SuiteConfig = Readonly<{
  kind: "suite";
  target?: ServiceOutputRef;
  /** Name of the system under test, recorded with the run. */
  label?: string;
  outputDir?: string;
  envFiles: readonly EnvFileConfig[];
  model: ModelConfig;
  executors: Readonly<Record<string, ExecutorConfig>>;
  modalitySelectors: Readonly<Record<string, ComponentConfig>>;
  services: Readonly<Record<string, ServiceConfig>>;
  runtimeObservers: readonly ComponentConfig[];
  /** The longest a resource owner waits for any runtime observer per event; observers may only ask for less. */
  runtimeObserverTimeoutMs: number;
  /** Per-hook and output-collection deadline for journey and executor observers. */
  observerTimeoutMs: number;
  /** Per-phase deadline for executor close and environment teardown. */
  cleanupTimeoutMs: number;
  /** In YAML declaration order. */
  tests: readonly TestConfig[];
}>;

/**
 * `report` sections (suite and test level) belong to the reporting layer, which parses them itself.
 * The host accepts the key so one file can configure both, but never reads it.
 */
const reportingSection = "report";
export const defaultRuntimeObserverTimeoutMs = 30_000;
export const defaultObserverTimeoutMs = 30_000;
export const defaultCleanupTimeoutMs = 30_000;

const known = (value: Record<string, unknown>, keys: readonly string[], label: string) => {
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw new Error(`Unknown setting ${label}.${key}`);
};
/** Renamed configuration keys. Old configurations fail and name the replacement; they are never migrated silently. */
const renamed = (value: Record<string, unknown>, keys: Readonly<Record<string, string>>, label: string) => {
  for (const [from, to] of Object.entries(keys)) {
    if (Object.hasOwn(value, from)) throw new JourneyConfigError(`${label ? `${label}.` : ""}\`${from}:\` was renamed to \`${to}:\``);
  }
};
const list = (value: unknown, label: string): unknown[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value;
};
const record = <T>(value: unknown, label: string, parse: (item: unknown, key: string) => T): Record<string, T> =>
  Object.fromEntries(Object.entries(optionsObject(value ?? {}, label)).map(([key, item]) => [key, parse(item, key)]));

function component(value: unknown, label: string, extra: readonly string[] = []): ComponentConfig & Record<string, unknown> {
  const raw = optionsObject(value, label);
  known(raw, ["use", "options", ...extra], label);
  return { ...raw, use: requiredString(raw.use, `${label}.use`), options: optionsObject(raw.options ?? {}, `${label}.options`) };
}

function modelComponent(value: unknown): ModelConfig {
  const model = component(value, "model", ["extensions"]);
  const ids = new Set<string>();
  const extensions = list(model.extensions, "model.extensions").map((item, index): ModelExtensionConfig => {
    const label = `model.extensions[${index}]`;
    const extension = component(item, label, ["id"]);
    const id = requiredString(extension.id, `${label}.id`);
    if (id.includes("/")) throw new Error(`${label}.id ${id} must not contain "/"`);
    if (ids.has(id)) throw new Error(`Duplicate model extension ${id}`);
    ids.add(id);
    return { id, use: extension.use, options: extension.options };
  });
  return { use: model.use, options: model.options, extensions };
}

/** A resolver selection with opaque structured options; the selected resolver validates their meaning. */
function resolverSelection(value: unknown, label: string): ResolverSelection {
  const raw = optionsObject(value, label);
  const settings = { use: true, policies: true, options: true } satisfies Record<keyof ResolverSelection, true>;
  known(raw, Object.keys(settings), label);
  const use = requiredString(raw.use, `${label}.use`);
  return { use,
    ...(raw.policies === undefined ? {} : { policies: record(raw.policies, `${label}.policies`, (policy, slot) => requiredString(policy, `${label}.policies.${slot}`)) }),
    ...(raw.options === undefined ? {} : { options: optionsObject(raw.options, `${label}.options`) })
  };
}

function parseChecks(value: unknown, label: string): readonly string[] {
  const items = stringArray(value, label);
  const seen = new Set<string>();
  for (const name of items) {
    if (seen.has(name)) throw new Error(`Duplicate check ${name} in ${label}`);
    seen.add(name);
  }
  return items;
}

function fixtureEnvironment(value: unknown, label: string) {
  const definition = component(value, label, ["inputs", "dependsOn"]);
  const inputs = record(definition.inputs, label + ".inputs", (ref, key) => outputRef(ref, label + ".inputs." + key));
  return { use: definition.use, options: definition.options, inputs,
    ...(definition.dependsOn === undefined ? {} : { dependsOn: stringArray(definition.dependsOn, label + ".dependsOn") }) };
}

function test(id: string, value: unknown, suite: Pick<SuiteConfig, "executors" | "modalitySelectors" | "services">): TestConfig {
  const raw = optionsObject(value, `tests.${id}`);
  renamed(raw, { "profiles": "inputModes" }, `tests.${id}`);
  known(raw, ["journeys", "inputModes", "environment", "timeoutMs", "services", "materialisation", reportingSection], `tests.${id}`);
  const journeys = list(raw.journeys, `tests.${id}.journeys`).map((item, index): JourneyItemConfig => {
    const label = `tests.${id}.journeys[${index}]`;
    const journey = optionsObject(item, label);
    renamed(journey, { adapter: "executor" }, label);
    known(journey, ["id", "source", "select", "executor", "resolver", "checks", "operations"], label);
    const executor = requiredString(journey.executor, `${label}.executor`);
    const itemId = requiredString(journey.id, `${label}.id`);
    if (itemId.includes(".")) throw new Error(`Journey item ${itemId} cannot contain ".": operation references separate the item from its alias with it`);
    if (!Object.hasOwn(suite.executors, executor)) throw new Error(`Unknown executor ${executor} for journey ${itemId}`);
    return {
      id: itemId, executor, source: requiredString(journey.source, `${label}.source`), select: requiredString(journey.select, `${label}.select`),
      ...(journey.resolver === undefined ? {} : { resolver: resolverSelection(journey.resolver, `${label}.resolver`) }),
      ...(journey.checks === undefined ? {} : { checks: parseChecks(journey.checks, `${label}.checks`) }),
      operations: record(journey.operations, `${label}.operations`, (selector, name) => requiredString(selector, `${label}.operations.${name}`))
    };
  });
  if (!journeys.length) throw new Error(`Test ${id} needs at least one journey`);
  const itemIds = new Set<string>();
  for (const item of journeys) {
    if (itemIds.has(item.id)) throw new Error(`Duplicate journey item ${item.id} in test ${id}`);
    itemIds.add(item.id);
  }
  const inputModeIds = new Set<string>();
  const inputModes = list(raw.inputModes, `tests.${id}.inputModes`).map((item): InputModeConfig => {
    const inputMode = optionsObject(item, `test ${id} input mode`);
    known(inputMode, ["id", "journeys"], `test ${id} input mode`);
    const inputModeId = requiredString(inputMode.id, "input mode id");
    if (inputModeIds.has(inputModeId)) throw new Error(`Duplicate input mode ${inputModeId}`);
    inputModeIds.add(inputModeId);
    const assignments = optionsObject(inputMode.journeys, `input mode ${inputModeId}.journeys`);
    for (const key of Object.keys(assignments)) if (!itemIds.has(key)) throw new Error(`Unknown journey ${key} in input mode ${inputModeId}`);
    const journeysByItem = Object.fromEntries([...itemIds].map((itemId) => {
      const name = requiredString(assignments[itemId], `input mode ${inputModeId}.journeys.${itemId}`);
      if (!Object.hasOwn(suite.modalitySelectors, name)) throw new Error(`Unknown modality selector ${name}`);
      return [itemId, name];
    }));
    return { id: inputModeId, journeys: journeysByItem };
  });
  if (!inputModes.length) throw new Error(`Test ${id} needs at least one input mode`);
  const services = list(raw.services, `tests.${id}.services`).map((key) => {
    const name = requiredString(key, `tests.${id}.services`);
    if (!Object.hasOwn(suite.services, name)) throw new Error(`tests.${id}.services references unknown service ${name}`);
    return name;
  });
  if (raw.timeoutMs !== undefined && typeof raw.timeoutMs !== "number" && typeof raw.timeoutMs !== "string") throw new Error(`tests.${id}.timeoutMs must be a number`);
  return {
    id, journeys, inputModes, services,
    ...(raw.environment !== undefined ? { environment: fixtureEnvironment(raw.environment, `tests.${id}.environment`) } : {}),
    ...(raw.timeoutMs !== undefined ? { timeoutMs: raw.timeoutMs as number | string } : {}),
    ...(raw.materialisation !== undefined ? { materialisation: materialisationPath(raw.materialisation, `tests.${id}.materialisation`) } : {})
  };
}

/** Every test owns its file, so the paths must be comparable before any environment variable is known. */
function materialisationPath(value: unknown, label: string): string {
  const path = requiredString(value, label);
  if (path.includes("${")) throw new Error(`${label} cannot refer to environment variables`);
  return normalize(path);
}

function requireOwnMaterialisations(tests: readonly TestConfig[]): void {
  const owners = new Map<string, string>();
  for (const { id, materialisation } of tests) {
    if (materialisation === undefined) continue;
    const owner = owners.get(materialisation);
    if (owner) throw new Error(`Tests ${owner} and ${id} have the same materialisation ${materialisation}`);
    owners.set(materialisation, id);
  }
}

/** The only place raw YAML becomes typed configuration; every unknown key is rejected. */
export function parseSuiteConfig(raw: Record<string, unknown>, testOrder: readonly string[]): SuiteConfig {
  renamed(raw, { adapters: "executors", "profiles": "modalitySelectors", policies: "modalitySelectors" }, "");
  known(raw, ["kind", "label", "outputDir", "envFiles", "model", "executors", "modalitySelectors", "services", "runtimeObservers", "runtimeObserverTimeoutMs", "observerTimeoutMs", "cleanupTimeoutMs", "tests", "target", reportingSection], "configuration");
  if (raw.kind !== "suite") throw new Error("Configuration kind must be suite");
  const executors = record(raw.executors, "executors", (value, name): ExecutorConfig => {
    renamed(optionsObject(value, `executors.${name}`), { driver: "client" }, `executors.${name}`);
    const executor = component(value, `executors.${name}`, ["client", "observers", "inputs"]);
    return {
      use: executor.use, options: executor.options,
      inputs: record(executor.inputs, `executors.${name}.inputs`, (ref, key) => outputRef(ref, `executors.${name}.inputs.${key}`)),
      ...(executor.client !== undefined ? { client: component(executor.client, `executors.${name}.client`) } : {}),
      observers: list(executor.observers, `executors.${name}.observers`).map((item, index) => component(item, `executors.${name}.observers[${index}]`))
    };
  });
  const modalitySelectors = record(raw.modalitySelectors, "modalitySelectors", (value, name) => component(value, `modalitySelectors.${name}`));
  const services = record(raw.services, "services", (value, name): ServiceConfig => {
    const service = component(value, `services.${name}`, ["dependsOn", "inputs"]);
    const inputs = record(service.inputs, `services.${name}.inputs`, (ref, key) => outputRef(ref, `services.${name}.inputs.${key}`));
    return { use: service.use, options: service.options, inputs, dependsOn: [...new Set([
      ...(service.dependsOn === undefined ? [] : stringArray(service.dependsOn, `services.${name}.dependsOn`)),
      ...Object.values(inputs).map((ref) => ref.service)
    ])] };
  });
  for (const [name, service] of Object.entries(services)) {
    for (const dependency of service.dependsOn) if (!Object.hasOwn(services, dependency)) throw new Error(`services.${name}.dependsOn references unknown service ${dependency}`);
  }
  for (const [name, executor] of Object.entries(executors)) {
    for (const [key, ref] of Object.entries(executor.inputs)) if (!Object.hasOwn(services, ref.service)) throw new Error(`executors.${name}.inputs.${key} references unknown service ${ref.service}`);
  }
  const target = raw.target === undefined ? undefined : outputRef(raw.target, "target");
  if (target && !Object.hasOwn(services, target.service)) throw new Error(`Unknown target service ${target.service}`);
  optionsObject(raw.tests, "tests");
  if (!testOrder.length) throw new Error("At least one test is required");
  const envFiles = list(raw.envFiles, "envFiles").map((entry, index): EnvFileConfig => {
    if (typeof entry === "string") return { path: entry };
    const item = optionsObject(entry, `envFiles[${index}]`);
    knownOptions(item, ["path", "env", "optional"]);
    if (item.path === undefined && item.env === undefined) throw new Error(`envFiles[${index}] needs path or env`);
    return { ...(item.path !== undefined ? { path: requiredString(item.path, "envFiles.path") } : {}), ...(item.env !== undefined ? { env: requiredString(item.env, "envFiles.env") } : {}), ...(item.optional === true ? { optional: true } : {}) };
  });
  const runtimeObserverTimeoutMs = timeoutMs(raw.runtimeObserverTimeoutMs, defaultRuntimeObserverTimeoutMs, "runtimeObserverTimeoutMs");
  const observerTimeoutMs = timeoutMs(raw.observerTimeoutMs, defaultObserverTimeoutMs, "observerTimeoutMs");
  const cleanupTimeoutMs = timeoutMs(raw.cleanupTimeoutMs, defaultCleanupTimeoutMs, "cleanupTimeoutMs");
  const suite = { executors, modalitySelectors, services };
  const tests = testOrder.map((id) => {
    try { return test(id, (raw.tests as Record<string, unknown>)[id], suite); }
    // A structural error is not fixed by selecting another test, so no alternatives are offered.
    catch (error) { throw new JourneyConfigError(error instanceof Error ? error.message : "Invalid test", { testId: id }); }
  });
  requireOwnMaterialisations(tests);
  return Object.freeze({
    kind: "suite", ...(target ? { target } : {}), envFiles, model: modelComponent(raw.model), executors, modalitySelectors, services, tests,
    runtimeObservers: list(raw.runtimeObservers, "runtimeObservers").map((entry, index) => component(entry, `runtimeObservers[${index}]`)),
    runtimeObserverTimeoutMs, observerTimeoutMs, cleanupTimeoutMs,
    ...(raw.label !== undefined ? { label: requiredString(raw.label, "label") } : {}),
    ...(raw.outputDir !== undefined ? { outputDir: optionalString(raw.outputDir, "outputDir") } : {})
  });
}
