import { immutableSnapshot } from "@openuji/journey-core";
import { dirname, resolve } from "node:path";
import { serviceFilesPrefix } from "@openuji/journey-run-record";
import { fileEvidenceStore } from "@openuji/journey-run-record/node";
import { assertContract, plainObject, serviceLifecycle, sourceIdentityContract, type JourneyArtifactStore, type StartedService, type ObservationPublisher, type ServiceLifecycleObservation } from "@openuji/journey-plugin";
import { withAcquisitionScope, type ResourceOwner } from "@openuji/journey-runner";
import { loadSuiteConfig, JourneyConfigError, type LoadedSuiteConfig } from "./config/load.js";
import type { ServiceConfig } from "./config/schema.js";
import { resolveInputs, validateInputs, type ServiceValues } from "./inputs.js";
import { pluginContext, preflightArtifacts } from "./plugins/context.js";
import { pluginLoader, type LoadedPlugin, type PluginLoader } from "./plugins/loader.js";

export type LoadedService = Readonly<{ key: string; definition: ServiceConfig; component: LoadedPlugin<"service"> }>;
export type ActiveService = Readonly<{ key: string; lease: StartedService; artifacts: JourneyArtifactStore }>;

export function serviceContext(loaded: LoadedSuiteConfig, key: string, artifacts: JourneyArtifactStore, observations?: ObservationPublisher) {
  return pluginContext({ configPath: loaded.path, env: loaded.env, testId: "service", componentId: `services.${key}`, artifacts, observations });
}

/** How one run starts, inspects and releases each of its services. */
export type ServiceAcquisition = Readonly<{
  start(entry: LoadedService, values: ServiceValues): Promise<ActiveService>;
  release(service: ActiveService): Promise<void>;
  /** Sees each handle once it is owned, before its outputs are validated. */
  started?(service: ActiveService): void;
}>;

type ServiceLifecycleState = { active: boolean; readonly settled: Promise<void>; finish(): void };

function createServiceLifecycleState(): ServiceLifecycleState {
  let finish!: () => void;
  const settled = new Promise<void>((resolve) => { finish = resolve; });
  return { active: false, settled, finish };
}

function buildDependentsMap(entries: readonly LoadedService[]): Map<string, string[]> {
  const dependents = new Map<string, string[]>(entries.map((entry) => [entry.key, []]));
  for (const entry of entries) {
    for (const dependency of entry.definition.dependsOn) dependents.get(dependency)?.push(entry.key);
  }
  return dependents;
}

async function releaseWithBarrier(
  entry: LoadedService,
  started: ActiveService,
  owner: ResourceOwner,
  acquisition: ServiceAcquisition,
  states: ReadonlyMap<string, ServiceLifecycleState>,
  dependents: ReadonlyMap<string, readonly string[]>
): Promise<void> {
  const state = states.get(entry.key)!;
  const releaseOwn = async () => {
    try { await acquisition.release(started); }
    finally { state.active = false; state.finish(); }
  };
  const activeDependents = (dependents.get(entry.key) ?? []).filter((key) => states.get(key)?.active);
  if (!activeDependents.length) return releaseOwn();
  owner.unconfirmed({
    name: "DependentReleaseBlockedError",
    message: `services.${entry.key} release deferred because dependent service(s) ${activeDependents.join(", ")} are still active`
  });
  const waiting = activeDependents.map((key) => states.get(key)!.settled);
  void Promise.all(waiting).then(() => {
    owner.defer(`services.${entry.key} late release`, releaseOwn);
  });
}

/**
 * Start `entries` in dependency order. `owner` owns each handle from the moment its start begins, so
 * independent services release best-effort in reverse while a dependency waits for active dependents
 * to terminate (or reconciles late once they settle). Outputs are validated only once the handle is owned.
 */
export async function startServices(owner: ResourceOwner, entries: readonly LoadedService[], acquisition: ServiceAcquisition): Promise<ServiceValues> {
  const states = new Map(entries.map((entry) => [entry.key, createServiceLifecycleState()]));
  const dependents = buildDependentsMap(entries);
  let values: ServiceValues = Object.freeze({});
  for (const entry of entries) {
    const inputs = values;
    const state = states.get(entry.key)!;
    const service = await owner.acquire(
      `services.${entry.key}`,
      async () => {
        state.active = true;
        try { return await acquisition.start(entry, inputs); }
        catch (error) { state.active = false; state.finish(); throw error; }
      },
      (started) => releaseWithBarrier(entry, started, owner, acquisition, states, dependents)
    );
    const outputs = serviceOutputs(entry, service.lease);
    acquisition.started?.(service);
    values = Object.freeze({ ...values, [entry.key]: outputs });
  }
  return values;
}

function assertLeaseHandle(key: string, lease: unknown): StartedService {
  const item = lease as Partial<StartedService> | null;
  if (!item || typeof item !== "object" || typeof item.release !== "function" || !item.outputs || typeof item.outputs !== "object" || Array.isArray(item.outputs)) {
    throw new Error(`services.${key} did not return an acquisition handle`);
  }
  return item as StartedService;
}

/** Acquires a handle for `startServices`, which owns it before outputs are inspected. */
export async function startService(entry: LoadedService, loaded: LoadedSuiteConfig, values: ServiceValues, outputDir: string, signal?: AbortSignal, artifacts = fileEvidenceStore(outputDir, serviceFilesPrefix(entry.key)), observations?: ObservationPublisher): Promise<ActiveService> {
  await publishPhase(observations, "starting");
  let lease: StartedService;
  try {
    const inputs = resolveInputs(entry.component.plugin, entry.definition.inputs, values, `services.${entry.key}`);
    const service = await entry.component.create({ inputs }, serviceContext(loaded, entry.key, artifacts, observations));
    try { lease = assertLeaseHandle(entry.key, await service.start({ signal })); } catch (error) { throw new Error(`services.${entry.key}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }); }
  } catch (error) { await publishPhase(observations, "failed"); throw error; }
  await publishPhase(observations, "ready");
  return Object.freeze({ key: entry.key, lease, artifacts });
}

async function publishPhase(observations: ObservationPublisher | undefined, phase: ServiceLifecycleObservation["phase"]): Promise<void> {
  await observations?.publish(serviceLifecycle, { phase });
}

export async function releaseService(service: ActiveService, observations?: ObservationPublisher): Promise<void> {
  await publishPhase(observations, "releasing");
  try { await service.lease.release(); } catch (error) { await publishPhase(observations, "failed"); throw error; }
  await publishPhase(observations, "released");
}

export function serviceOutputs(entry: LoadedService, lease: StartedService): Readonly<Record<string, unknown>> {
  const validLease = assertLeaseHandle(entry.key, lease);
  const rawOutputs = plainObject(validLease.outputs, `services.${entry.key}.outputs`);
  const declared = entry.component.plugin.outputs ?? {};
  for (const name of Object.keys(rawOutputs)) {
    if (!Object.hasOwn(declared, name)) throw new Error(`services.${entry.key} produced undeclared output ${name}`);
  }
  const parsed: Record<string, unknown> = {};
  for (const [name, rawContract] of Object.entries(declared)) {
    if (!Object.hasOwn(rawOutputs, name)) throw new Error(`services.${entry.key} did not produce output ${name}`);
    const contract = assertContract(rawContract, `services.${entry.key}.outputs.${name}`);
    try {
      parsed[name] = contract.parse(rawOutputs[name]);
    } catch (error) {
      throw new Error(`services.${entry.key}.outputs.${name} (${contract.id}): ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }
  return immutableSnapshot(parsed);
}

/** Pure dependency ordering. `keys` omitted selects every service. */
export function orderServices(services: Readonly<Record<string, ServiceConfig>>, keys?: readonly string[]): string[] {
  const visit = (key: string, order: readonly string[], visiting: readonly string[]): readonly string[] => {
    if (order.includes(key)) return order;
    if (!Object.hasOwn(services, key)) throw new JourneyConfigError(`Unknown service ${key}`);
    if (visiting.includes(key)) throw new JourneyConfigError(`Circular services.dependsOn involving ${key}`);
    const dependencies = services[key].dependsOn.reduce((result, dependency) => visit(dependency, result, [...visiting, key]), order);
    return [...dependencies, key];
  };
  return [...(keys ?? Object.keys(services)).reduce((order, key) => visit(key, order, []), [] as readonly string[])];
}

export async function loadServices(loaded: LoadedSuiteConfig, load: PluginLoader, keys: readonly string[], checkTarget = false, management = false): Promise<LoadedService[]> {
  const result: LoadedService[] = [];
  for (const key of keys) {
    const definition = loaded.config.services[key];
    const context = serviceContext(loaded, key, preflightArtifacts);
    const component = await load("service", definition, `services.${key}`, context, undefined, Object.keys(definition.inputs), management);
    const contracts = Object.fromEntries(result.map((entry) => [entry.key, entry.component.plugin.outputs ?? {}]));
    validateInputs(component.plugin, definition.inputs, contracts, `services.${key}`);
    result.push(Object.freeze({ key, definition, component }));
  }
  if (checkTarget && loaded.config.target) {
    const target = loaded.config.target;
    if (result.find((entry) => entry.key === target.service)?.component.plugin.outputs?.[target.output]?.id !== sourceIdentityContract.id) throw new JourneyConfigError("target must reference a source-identity output of a selected service");
  }
  return result;
}

export function outputDirectory(loaded: LoadedSuiteConfig, override?: string): string {
  return override ?? resolve(dirname(loaded.path), loaded.config.outputDir ?? "test-results");
}
/** Separate explicit service-management diagnostics from published run outputs. */
export function serviceDiagnosticsDirectory(loaded: LoadedSuiteConfig, override?: string): string {
  return override ? resolve(override) : resolve(dirname(loaded.path), ".runtime/service-diagnostics");
}
export type ServicesOptions = {
  service?: string;
  env?: Record<string, string | undefined>;
  /** Diagnostics directory for explicit service management; defaults to `.runtime/service-diagnostics` next to the config. */
  outputDir?: string;
  signal?: AbortSignal;
};

/** Explicit management always selects the dependency closure; successful up leaves owned resources running. */
export async function runConfiguredServices(path: string, action: "up" | "down", options: ServicesOptions = {}): Promise<void> {
  const loaded = await loadSuiteConfig(path, options.env, action !== "down");
  const keys = orderServices(loaded.config.services, options.service === undefined ? undefined : [options.service]);
  const directory = serviceDiagnosticsDirectory(loaded, options.outputDir);
  const services = await loadServices(loaded, pluginLoader(loaded.path, loaded.env), keys, false, action === "down");
  if (action === "down") {
    const errors: unknown[] = [];
    for (const entry of [...services].reverse()) try { await entry.component.stopConfigured(); } catch (error) { errors.push(new Error(`services.${entry.key}: ${error instanceof Error ? error.message : String(error)}`, { cause: error })); }
    if (errors.length) throw new AggregateError(errors, `Stopping configured services failed: ${errors.map(String).join("; ")}`);
    return;
  }
  // A failed start releases what already started; a successful one leaves every service running.
  await withAcquisitionScope({ signal: options.signal, cleanupTimeoutMs: loaded.config.cleanupTimeoutMs }, (owner) => startServices(owner, services, {
    start: (entry, values) => startService(entry, loaded, values, directory, options.signal),
    release: (service) => releaseService(service)
  })).catch((error: unknown) => {
    throw new Error(`Service startup failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  });
}
