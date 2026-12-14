import { immutableSnapshot } from "@journey-mesh/core";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  requireEffectCoverage,
  type Contract,
  type ExecutorDependencies,
  type ExecutorDiscoveryInput,
  type ExecutorPlugin,
  type ServicePlugin,
  type ServiceDependencies,
  type JourneyMeshPlugin,
  type JourneyPluginContext,
  type JourneyPluginKind,
  type MaterialisationInputs,
  type MaterialisingExecutor,
  type PluginOfKind,
  type TransitionSelection
} from "@journey-mesh/plugin";
import { configContext } from "./context.js";
import { interpolate, type Environment } from "../config/load.js";
import type { ComponentConfig, ModelConfig } from "../config/schema.js";

/** What `create()` returns for each plugin kind. */
export type ComponentOf<K extends JourneyPluginKind> = Awaited<ReturnType<PluginOfKind<K>["create"]>>;
/** Kinds whose components are created from settings and a context alone; executors, services and models also take dependencies. */
export type ComponentKind = Exclude<JourneyPluginKind, "executor" | "service" | "environment" | "model">;

/** A component whose options are parsed; `create` builds a fresh instance. */
export type LoadedPlugin<K extends ComponentKind> = Readonly<{
  plugin: PluginOfKind<K>;
  /** The parsed options; only the plugin knows what they mean. */
  settings: unknown;
  create(runtimeContext?: JourneyPluginContext): Promise<ComponentOf<K>>;
}>;
/** An executor observer whose options are parsed, with the plan check kinds it claims to verify. */
export type LoadedExecutorObserver = LoadedPlugin<"executor-observer"> & Readonly<{
  label: string;
  verifiedChecks: ReadonlySet<string>;
}>;
export type LoadedEnvironment = Readonly<{
  plugin: PluginOfKind<"environment">;
  settings: unknown;
  create(dependencies: ServiceDependencies, context: JourneyPluginContext): Promise<ComponentOf<"environment">>;
}>;
export type LoadedExecutor = Readonly<{
  plugin: ExecutorPlugin;
  /** Preflight check of the executor's owned operations and preflight selections, with the preflight client when it has one. */
  validate(dependencies?: Readonly<{ client?: unknown; selections?: readonly TransitionSelection[] }>): void;
  create(dependencies: ExecutorDependencies, runtimeContext?: JourneyPluginContext): Promise<ComponentOf<"executor">>;
  /** The executor's discovery mode, for `journey-mesh discover` only. */
  createDiscovery(dependencies: ExecutorDependencies, discovery: ExecutorDiscoveryInput, runtimeContext?: JourneyPluginContext): Promise<ComponentOf<"executor">>;
  /** For `journey-mesh materialise` and the tests that perform what it wrote. Absent when the executor cannot derive materialisations. */
  materialisation?: LoadedMaterialisation;
}>;
export type LoadedMaterialisation = Readonly<{
  inputs: MaterialisationInputs;
  create(dependencies: ExecutorDependencies, runtimeContext: JourneyPluginContext): Promise<MaterialisingExecutor>;
}>;
/** A model with its extensions: `create` builds the extensions, then the model that takes them. */
export type LoadedModel = Readonly<{
  plugin: PluginOfKind<"model">;
  create(runtimeContext?: JourneyPluginContext): Promise<ComponentOf<"model">>;
}>;
export type LoadedServicePlugin = Readonly<{
  plugin: ServicePlugin;
  settings: unknown;
  create(dependencies: ServiceDependencies, runtimeContext?: JourneyPluginContext): Promise<ComponentOf<"service">>;
}>;

export type PluginLoader = Readonly<{
  /** Import `use` and check its kind; options are neither interpolated nor parsed. */
  resolve<K extends JourneyPluginKind>(kind: K, use: string, label: string): Promise<PluginOfKind<K>>;
  load<K extends ComponentKind>(
    kind: K, component: ComponentConfig, label: string, context: JourneyPluginContext,
    /** Checked before options are parsed, e.g. client and observer compatibility with an executor. */
    compatible?: (plugin: PluginOfKind<K>) => void
  ): Promise<LoadedPlugin<K>>;
  loadExecutorObserver(
    component: ComponentConfig, label: string, context: JourneyPluginContext,
    compatible?: (plugin: PluginOfKind<"executor-observer">) => void
  ): Promise<LoadedExecutorObserver>;
  /** The model and the extensions it is configured with; each extension must implement the model's extension contract. */
  loadModel(component: ModelConfig, label: string, context: JourneyPluginContext): Promise<LoadedModel>;
  loadEnvironment(component: ComponentConfig, label: string, context: JourneyPluginContext, inputNames: readonly string[]): Promise<LoadedEnvironment>;
  loadExecutor(component: ComponentConfig, label: string, context: JourneyPluginContext, inputNames: readonly string[]): Promise<LoadedExecutor>;
  loadService(component: ComponentConfig, label: string, context: JourneyPluginContext, inputNames: readonly string[]): Promise<LoadedServicePlugin>;
}>;

/** Plugin kinds renamed by the client/executor/modality-selector terminology; configurations and plugins are not migrated silently. */
const renamedKinds: Readonly<Record<string, JourneyPluginKind>> = { driver: "client", adapter: "executor", observer: "executor-observer", "profile": "modality-selector", policy: "modality-selector" };
const fn = (value: unknown, key: string) => typeof (value as Record<string, unknown> | null)?.[key] === "function";
const optFn = (value: unknown, key: string) => {
  const member = (value as Record<string, unknown> | null)?.[key];
  return member === undefined || typeof member === "function";
};
const nonEmptyStr = (value: unknown, key: string) => {
  const member = (value as Record<string, unknown> | null)?.[key];
  return typeof member === "string" && member.trim().length > 0;
};
const optStr = (value: unknown, key: string) => {
  const member = (value as Record<string, unknown> | null)?.[key];
  return member === undefined || typeof member === "string";
};
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** Runtime shape checks at the dynamic-import boundary, so the rest of the host can rely on the types. */
const shapes: Record<JourneyPluginKind, (value: unknown) => boolean> = {
  model: (value) => isObject(value) && fn(value, "compile") && fn(value, "resolveOperation") && optFn(value, "view") && optFn(value, "declareMaterializations"),
  // What an extension holds is the model's contract; the contract's parse checks it.
  "model-extension": (value) => value !== undefined && value !== null,
  executor: (value) => isObject(value) && nonEmptyStr(value, "name") && optStr(value, "version") && fn(value, "createSession") && optFn(value, "describeOperation") && optFn(value, "validateTransitionDecision"),
  client: (value) => isObject(value),
  "executor-observer": (value) => isObject(value) && isObject((value as { observer?: unknown }).observer) && fn(value, "output"),
  "runtime-observer": (value) => isObject(value) && fn(value, "start") && fn(value, "close"),
  "modality-selector": (value) => isObject(value) && nonEmptyStr(value, "id") && optStr(value, "label") && optFn(value, "appliesTo") && optFn(value, "selectInputModality") && optFn(value, "selectModalities"),
  environment: (value) => isObject(value) && optFn(value, "setup") && optFn(value, "teardown") && optFn(value, "verifyEffect"),
  service: (value) => isObject(value) && nonEmptyStr(value, "name") && (fn(value, "acquire") ? !("resolve" in value) : fn(value, "resolve") && !("acquire" in value))
};

function checkedComponent<K extends JourneyPluginKind>(kind: K, creator: string, created: unknown): ComponentOf<K> {
  if (!shapes[kind](created)) throw new Error(`${creator} must create a ${kind}`);
  return created as ComponentOf<K>;
}

/** An extension's value as its model's contract reads it. */
function checkedExtension(contract: Contract<unknown>, label: string, value: unknown): unknown {
  if (!contract.parse) return value;
  try { return contract.parse(value); }
  catch (error) { throw new Error(`${label}: ${error instanceof Error ? error.message : `does not implement ${contract.id}`}`); }
}

/** Import each referenced module once and check that it exports a plugin. */
function pluginImporter(configPath: string): (reference: string) => Promise<JourneyMeshPlugin> {
  const modules = new Map<string, Promise<JourneyMeshPlugin>>();
  return (reference) => {
    const modulePath = reference.startsWith(".") || reference.startsWith("/")
      ? resolve(dirname(configPath), reference)
      : createRequire(configPath).resolve(reference);
    let pending = modules.get(modulePath);
    if (!pending) {
      pending = import(pathToFileURL(modulePath).href).then((module: { journeyMeshPlugin?: JourneyMeshPlugin }) => {
        const plugin = module.journeyMeshPlugin;
        const kind = (plugin as { kind?: unknown } | undefined)?.kind;
        if (typeof kind === "string" && Object.hasOwn(renamedKinds, kind)) {
          throw new Error(`Plugin ${reference}: plugin kind \`${kind}\` was renamed to \`${renamedKinds[kind]}\``);
        }
        if (plugin && Object.hasOwn(plugin, "automation") && !Object.hasOwn(plugin, "observationContract")) {
          throw new Error(`Plugin ${reference}: property \`automation\` was renamed to \`observationContract\``);
        }
        if (!plugin || !Object.hasOwn(shapes, plugin.kind) || typeof plugin.parse !== "function" || typeof plugin.create !== "function") {
          throw new Error(`Plugin ${reference} must export journeyMeshPlugin with a known kind, parse and create`);
        }
        return plugin;
      });
      modules.set(modulePath, pending);
    }
    return pending;
  };
}

/** Extensions whose contract matches the model's, created and checked by that contract when the model is created. */
async function loadExtensions(
  load: PluginLoader["load"], model: PluginOfKind<"model">, component: ModelConfig, label: string, context: JourneyPluginContext
): Promise<(runtimeContext: JourneyPluginContext) => Promise<Readonly<Record<string, unknown>>>> {
  const contract = model.extensionContract;
  if (!component.extensions.length) return async () => Object.freeze({});
  if (!contract) throw new Error(`${label} ${component.use} declares no extension contract; it takes no extensions`);
  const loaded = await Promise.all(component.extensions.map(async (extension) => {
    const extensionLabel = `${label}.extensions.${extension.id}`;
    return { id: extension.id, label: extensionLabel, loaded: await load("model-extension", extension, extensionLabel, context, (plugin) => {
      if (plugin.extensionContract?.id !== contract.id) {
        throw new Error(`${extensionLabel} extension contract ${plugin.extensionContract?.id ?? "unspecified"} is incompatible with model extension contract ${contract.id}`);
      }
    }) };
  }));
  return async (runtimeContext) => {
    const values: Record<string, unknown> = {};
    for (const extension of loaded) values[extension.id] = checkedExtension(contract, extension.label, await extension.loaded.create(runtimeContext));
    return Object.freeze(values);
  };
}

/**
 * The single way components are loaded: resolve `use`, import once per module, check the kind,
 * interpolate options, parse them into settings, and create the component on demand.
 */
export function pluginLoader(configPath: string, env: Environment): PluginLoader {
  const importPlugin = pluginImporter(configPath);
  async function resolvePlugin<K extends JourneyPluginKind>(kind: K, use: string, label: string): Promise<PluginOfKind<K>> {
    const plugin = await importPlugin(interpolate(use, env, `${label}.use`));
    if (plugin.kind !== kind) throw new Error(`${label} requires a ${kind} plugin, received ${plugin.kind}`);
    return plugin as PluginOfKind<K>;
  }
  /** Immutable settings from the interpolated options; an environment must verify every effect its operations declare. */
  async function settingsOf(plugin: JourneyMeshPlugin, component: ComponentConfig, label: string, context: JourneyPluginContext, inputNames: readonly string[]): Promise<unknown> {
    const options = interpolate(component.options, env, `${label}.options`);
    try {
      const parsed = await plugin.parse(immutableSnapshot(options), configContext(context), Object.freeze({ names: Object.freeze([...inputNames]) }));
      const settings = parsed === undefined ? undefined : immutableSnapshot(parsed);
      if (plugin.kind === "environment") requireEffectCoverage(context.operations, plugin.verifiedEffects?.(settings) ?? []);
      return settings;
    }
    catch (error) { throw new Error(`${label}: ${error instanceof Error ? error.message : "invalid options"}`); }
  }
  async function load<K extends ComponentKind>(kind: K, component: ComponentConfig, label: string, context: JourneyPluginContext, compatible?: (plugin: PluginOfKind<K>) => void): Promise<LoadedPlugin<K>> {
    const plugin = await resolvePlugin(kind, component.use, label);
    compatible?.(plugin);
    const settings = await settingsOf(plugin, component, label, context, []);
    // Every component kind creates from settings and a context, so the call needs no per-kind branch.
    const creator: PluginOfKind<ComponentKind> = plugin;
    return Object.freeze({ plugin, settings, create: async (runtimeContext = context): Promise<ComponentOf<K>> => checkedComponent(kind, label, await creator.create(settings, runtimeContext)) });
  }
  return Object.freeze<PluginLoader>({
    resolve: resolvePlugin,
    load,
    async loadExecutorObserver(component, label, context, compatible): Promise<LoadedExecutorObserver> {
      const plugin = await resolvePlugin("executor-observer", component.use, label);
      compatible?.(plugin);
      const settings = await settingsOf(plugin, component, label, context, []);
      const verifiedChecks = parseVerifiedChecks(plugin.verifiedChecks?.(settings) ?? [], label);
      return Object.freeze({
        plugin, settings, label, verifiedChecks,
        create: async (runtimeContext = context) => checkedComponent("executor-observer", label, await plugin.create(settings, runtimeContext))
      });
    },
    async loadModel(component: ModelConfig, label: string, context: JourneyPluginContext): Promise<LoadedModel> {
      const plugin = await resolvePlugin("model", component.use, label);
      const extensions = await loadExtensions(load, plugin, component, label, context);
      const settings = await settingsOf(plugin, component, label, context, []);
      return Object.freeze({
        plugin,
        create: async (runtimeContext = context) =>
          checkedComponent("model", label, await plugin.create(settings, runtimeContext, Object.freeze({ extensions: await extensions(runtimeContext) })))
      });
    },
    async loadEnvironment(component, label, context, inputNames) {
      const plugin = await resolvePlugin("environment", component.use, label);
      const settings = await settingsOf(plugin, component, label, context, inputNames);
      return { plugin, settings, create: async (dependencies, runtimeContext) =>
        checkedComponent("environment", label, await plugin.create(settings, runtimeContext, dependencies)) };
    },
    async loadExecutor(component: ComponentConfig, label: string, context: JourneyPluginContext, inputNames: readonly string[]): Promise<LoadedExecutor> {
      const plugin = await resolvePlugin("executor", component.use, label);
      const settings = await settingsOf(plugin, component, label, context, inputNames);
      const { materialisation } = plugin;
      return Object.freeze({
        plugin,
        ...(materialisation ? { materialisation: {
          inputs: materialisation.inputs(settings),
          async create(dependencies: ExecutorDependencies, runtimeContext: JourneyPluginContext): Promise<MaterialisingExecutor> {
            const { executor, provider } = await materialisation.create(settings, runtimeContext, dependencies);
            return { executor: checkedComponent("executor", `${label} materialisation`, executor), provider };
          }
        } } : {}),
        validate: (dependencies = {}) =>
          plugin.validateOperations?.(settings, configContext(context), dependencies),
        create: async (dependencies: ExecutorDependencies, runtimeContext = context) =>
          checkedComponent("executor", label, await plugin.create(settings, runtimeContext, dependencies)),
        async createDiscovery(dependencies: ExecutorDependencies, discovery: ExecutorDiscoveryInput, runtimeContext = context) {
          if (!plugin.discovery) throw new Error(`${label} has no discovery mode`);
          return checkedComponent("executor", `${label} discovery mode`, await plugin.discovery.create(settings, runtimeContext, dependencies, discovery));
        }
      });
    },
    async loadService(component: ComponentConfig, label: string, context: JourneyPluginContext, inputNames: readonly string[]): Promise<LoadedServicePlugin> {
      const plugin = await resolvePlugin("service", component.use, label);
      const settings = await settingsOf(plugin, component, label, context, inputNames);
      return Object.freeze({
        plugin, settings,
        create: async (dependencies: ServiceDependencies, runtimeContext = context) =>
          checkedComponent("service", label, await plugin.create(settings, runtimeContext, dependencies))
      });
    }
  });
}

function parseVerifiedChecks(claimed: Iterable<string>, label: string): ReadonlySet<string> {
  if (!claimed || typeof (claimed as { [Symbol.iterator]?: unknown })[Symbol.iterator] !== "function") {
    throw new Error(`${label}: verifiedChecks must return an iterable of check kinds`);
  }
  const kinds = new Set<string>();
  for (const kind of claimed) {
    if (typeof kind !== "string" || !kind.trim()) throw new Error(`${label}: verifiedChecks must yield nonempty check kinds`);
    kinds.add(kind);
  }
  return kinds;
}
