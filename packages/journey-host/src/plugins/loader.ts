import { immutableSnapshot } from "@openuji/journey-core";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertContract,
  plainObject,
  requireEffectCoverage,
  type EnvironmentPlugin,
  type ExecutorDependencies,
  type ExecutorDiscoveryInput,
  type ExecutorPlugin,
  type ServicePlugin,
  type ServiceDependencies,
  type JourneyMeshPlugin,
  type JourneyPluginContext,
  type JourneyPluginKind,
  type PluginOfKind
} from "@openuji/journey-plugin";
import { configContext } from "./context.js";
import { interpolate, type Environment } from "../config/load.js";
import type { ComponentConfig } from "../config/schema.js";

/** What `create()` returns for each plugin kind. */
export type ComponentOf<K extends JourneyPluginKind> = Awaited<ReturnType<PluginOfKind<K>["create"]>>;
export type LoadedPlugin<K extends JourneyPluginKind> = Readonly<{
  plugin: PluginOfKind<K>;
  validate(client?: unknown): void;
  create(dependencies?: ExecutorDependencies | ServiceDependencies, runtimeContext?: JourneyPluginContext): Promise<ComponentOf<K>>;
  /** An executor's discovery mode, for `journey-mesh discover` only; fails for any other plugin. */
  createDiscovery(dependencies: ExecutorDependencies, discovery: ExecutorDiscoveryInput, runtimeContext?: JourneyPluginContext): Promise<ComponentOf<K>>;
  stopConfigured(context?: JourneyPluginContext): Promise<void>;
}>;
export type PluginLoader = <K extends JourneyPluginKind>(
  kind: K, component: ComponentConfig, label: string, context: JourneyPluginContext,
  /** Checked before options are parsed, e.g. client and observer compatibility with an executor. */
  compatible?: (plugin: PluginOfKind<K>) => void, inputNames?: readonly string[], management?: boolean
) => Promise<LoadedPlugin<K>>;

const kinds: readonly JourneyPluginKind[] = ["model", "executor", "client", "executor-observer", "runtime-observer", "modality-selector", "environment", "service"];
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
const isObject = (value: unknown) => value !== null && typeof value === "object" && !Array.isArray(value);

/** Runtime shape checks at the dynamic-import boundary, so the rest of the host can rely on the types. */
const shapes: Record<JourneyPluginKind, (value: unknown) => boolean> = {
  model: (value) => isObject(value) && fn(value, "compile") && fn(value, "resolveOperation") && optFn(value, "view") && optFn(value, "declareMaterializations"),
  executor: (value) => isObject(value) && nonEmptyStr(value, "name") && optStr(value, "version") && fn(value, "createSession") && optFn(value, "describeOperation"),
  client: (value) => isObject(value),
  "executor-observer": (value) => isObject(value) && isObject((value as { observer?: unknown }).observer) && fn(value, "output"),
  "runtime-observer": (value) => isObject(value) && fn(value, "start") && fn(value, "close"),
  "modality-selector": (value) => isObject(value) && nonEmptyStr(value, "id") && optStr(value, "label") && optFn(value, "appliesTo") && optFn(value, "selectInputModality"),
  environment: (value) => isObject(value) && optFn(value, "setup") && optFn(value, "teardown") && optFn(value, "verifyEffect"),
  service: (value) => isObject(value) && nonEmptyStr(value, "name") && fn(value, "start")
};

function validateContractMap(raw: unknown, label: string): void {
  if (raw === undefined) return;
  const map = plainObject(raw, label);
  for (const [name, entry] of Object.entries(map)) {
    assertContract(entry, `${label}.${name}`);
  }
}

function validatePluginContracts(plugin: JourneyMeshPlugin, reference: string): void {
  if (plugin.kind === "executor") {
    assertContract(plugin.observationContract, `Plugin ${reference}.observationContract`);
    if (plugin.clientContract !== undefined) assertContract(plugin.clientContract, `Plugin ${reference}.clientContract`);
    validateContractMap(plugin.inputs, `Plugin ${reference}.inputs`);
    validateContractMap(plugin.optionalInputs, `Plugin ${reference}.optionalInputs`);
    return;
  }
  if (plugin.kind === "client") {
    assertContract(plugin.clientContract, `Plugin ${reference}.clientContract`);
    return;
  }
  if (plugin.kind === "executor-observer") {
    assertContract(plugin.observationContract, `Plugin ${reference}.observationContract`);
    return;
  }
  if (plugin.kind === "service") {
    validateContractMap(plugin.inputs, `Plugin ${reference}.inputs`);
    validateContractMap(plugin.optionalInputs, `Plugin ${reference}.optionalInputs`);
    validateContractMap(plugin.outputs, `Plugin ${reference}.outputs`);
  }
}

/**
 * The single way components are loaded: resolve `use`, import once per module, check the kind,
 * interpolate options, parse them into settings, and create the component on demand.
 */
export function pluginLoader(configPath: string, env: Environment): PluginLoader {
  const modules = new Map<string, Promise<JourneyMeshPlugin>>();
  const importPlugin = (reference: string): Promise<JourneyMeshPlugin> => {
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
        if (!plugin || !kinds.includes(plugin.kind) || typeof plugin.parse !== "function" || typeof plugin.create !== "function") {
          throw new Error(`Plugin ${reference} must export journeyMeshPlugin with a known kind, parse and create`);
        }
        validatePluginContracts(plugin, reference);
        return plugin;
      });
      modules.set(modulePath, pending);
    }
    return pending;
  };
  async function load<K extends JourneyPluginKind>(
    kind: K, component: ComponentConfig, label: string, context: JourneyPluginContext, compatible?: (plugin: PluginOfKind<K>) => void, inputNames: readonly string[] = [], management = false
  ): Promise<LoadedPlugin<K>> {
    const plugin = await importPlugin(interpolate(component.use, env, `${label}.use`));
    if (plugin.kind !== kind) throw new Error(`${label} requires a ${kind} plugin, received ${plugin.kind}`);
    const typed = plugin as PluginOfKind<K>;
    compatible?.(typed);
    const options = management ? {} : interpolate(component.options, env, `${label}.options`);
    let settings: unknown;
    try {
      const parsed = management
        ? undefined
        : await plugin.parse(immutableSnapshot(options), configContext(context), Object.freeze({ names: Object.freeze([...inputNames]) }));
      settings = parsed === undefined ? undefined : immutableSnapshot(parsed);
      if (!management && typed.kind === "environment") {
        requireEffectCoverage(context.operations, (typed as EnvironmentPlugin).verifiedEffects?.(settings) ?? []);
      }
    }
    catch (error) { throw new Error(`${label}: ${error instanceof Error ? error.message : "invalid options"}`); }
    return Object.freeze({
      plugin: typed,
      validate(client?: unknown) {
        if (typed.kind === "executor") (typed as ExecutorPlugin).validateOperations?.(settings, configContext(context), { client });
      },
      async stopConfigured(runtimeContext = context) {
        if (typed.kind === "service") await (typed as ServicePlugin).stopConfigured?.(runtimeContext);
      },
      async create(dependencies: ExecutorDependencies | ServiceDependencies = { observers: [], inputs: Object.freeze({}) }, runtimeContext = context): Promise<ComponentOf<K>> {
        const created: unknown = plugin.kind === "executor"
          ? await plugin.create(settings, runtimeContext, dependencies as ExecutorDependencies)
          : plugin.kind === "service"
            ? await plugin.create(settings, runtimeContext, dependencies as ServiceDependencies)
            : await plugin.create(settings, runtimeContext);
        if (!shapes[kind](created)) throw new Error(`${label} must create a ${kind}`);
        return created as ComponentOf<K>;
      },
      async createDiscovery(dependencies: ExecutorDependencies, discovery: ExecutorDiscoveryInput, runtimeContext = context): Promise<ComponentOf<K>> {
        const mode = typed.kind === "executor" ? (typed as ExecutorPlugin).discovery : undefined;
        if (!mode) throw new Error(`${label} has no discovery mode`);
        const created: unknown = await mode.create(settings, runtimeContext, dependencies, discovery);
        if (!shapes[kind](created)) throw new Error(`${label} discovery mode must create a ${kind}`);
        return created as ComponentOf<K>;
      }
    });
  }
  return load;
}
