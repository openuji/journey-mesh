import { immutableSnapshot } from "@openuji/journey-core";
import { dirname, resolve } from "node:path";
import { serviceFilesPrefix } from "@openuji/journey-run-record";
import { fileEvidenceStore } from "@openuji/journey-run-record/node";
import { serviceLifecycle, sourceIdentityContract, type JourneyArtifactStore, type StartedService, type ObservationPublisher, type ServiceLifecycleObservation, type ServicePlugin } from "@openuji/journey-plugin";
import { withAcquisitionScope, withResourceScope, type ResourceOwner } from "@openuji/journey-runner";
import { interpolate, loadSuiteConfig, JourneyConfigError, type Environment, type LoadedSuiteConfig } from "./config/load.js";
import type { ComponentConfig, ServiceConfig } from "./config/schema.js";
import { resolveInputs, validateInputs, type ServiceValues } from "./inputs.js";
import { pluginContext, preflightArtifacts } from "./plugins/context.js";
import { pluginLoader, type LoadedServicePlugin, type PluginLoader } from "./plugins/loader.js";

export type LoadedService = Readonly<{ key: string; definition: ServiceConfig; component: LoadedServicePlugin }>;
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

function buildDependentsMap(entries: readonly Readonly<{ key: string; definition: ServiceConfig }>[]): Map<string, string[]> {
  const dependents = new Map<string, string[]>(entries.map((entry) => [entry.key, []]));
  for (const entry of entries) {
    for (const dependency of entry.definition.dependsOn) dependents.get(dependency)?.push(entry.key);
  }
  return dependents;
}

/**
 * The one release policy, for a run's services and for `services down` alike: release `key` as a disposal step of
 * `owner`, unless a dependent is still active (starting, or releasing past its window). Then the release is marked
 * unconfirmed and runs once those dependents settle. A dependent whose release failed has settled and blocks nothing.
 */
async function releaseWithBarrier(
  key: string,
  release: () => Promise<void>,
  owner: ResourceOwner,
  states: ReadonlyMap<string, ServiceLifecycleState>,
  dependents: ReadonlyMap<string, readonly string[]>
): Promise<void> {
  const state = states.get(key)!;
  const releaseOwn = async () => {
    try { await release(); }
    finally { state.active = false; state.finish(); }
  };
  const activeDependents = (dependents.get(key) ?? []).filter((dependent) => states.get(dependent)?.active);
  if (!activeDependents.length) return releaseOwn();
  owner.unconfirmed({
    name: "DependentReleaseBlockedError",
    message: `services.${key} release deferred because dependent service(s) ${activeDependents.join(", ")} are still active`
  });
  const waiting = activeDependents.map((dependent) => states.get(dependent)!.settled);
  void Promise.all(waiting).then(() => {
    owner.defer(`services.${key} late release`, releaseOwn);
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
      (started) => releaseWithBarrier(entry.key, () => acquisition.release(started), owner, states, dependents)
    );
    const outputs = serviceOutputs(entry, service.lease);
    acquisition.started?.(service);
    values = Object.freeze({ ...values, [entry.key]: outputs });
  }
  return values;
}

function assertReleasableHandle(key: string, lease: unknown): StartedService {
  const item = lease as Partial<StartedService> | null;
  if (!item || typeof item !== "object" || typeof item.release !== "function") {
    throw new Error(`services.${key} did not return an acquisition handle`);
  }
  return item as StartedService;
}

/** Acquires a handle for `startServices`, which owns it before outputs are inspected. */
export async function startService(entry: LoadedService, loaded: LoadedSuiteConfig, values: ServiceValues, outputDir: string, signal?: AbortSignal, artifacts = fileEvidenceStore(outputDir, serviceFilesPrefix(entry.key)), observations?: ObservationPublisher): Promise<ActiveService> {
  await publishPhase(observations, "starting");
  let lease: StartedService;
  try {
    const inputs = resolveInputs(entry.definition.inputs, values, entry.component.plugin, `services.${entry.key}`);
    const service = await entry.component.create({ inputs }, serviceContext(loaded, entry.key, artifacts, observations));
    try { lease = assertReleasableHandle(entry.key, await service.start({ signal })); } catch (error) { throw new Error(`services.${entry.key}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }); }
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
  if (!lease || typeof lease.release !== "function" || !lease.outputs || typeof lease.outputs !== "object" || Array.isArray(lease.outputs)) {
    throw new Error(`services.${entry.key} did not return an acquisition handle`);
  }
  const declared = entry.component.plugin.outputs ?? {};
  const parsed: Record<string, unknown> = { ...lease.outputs };
  for (const [name, contract] of Object.entries(declared)) {
    if (!Object.hasOwn(lease.outputs, name)) throw new Error(`services.${entry.key} did not produce output ${name}`);
    if (!contract.parse) continue;
    try { parsed[name] = contract.parse(lease.outputs[name]); }
    catch (error) {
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

/** Each service's inputs must match the outputs of the services before it. */
function validateServiceInputs(plugin: ServicePlugin, key: string, definition: ServiceConfig, before: readonly Readonly<{ key: string; plugin: ServicePlugin }>[]): void {
  validateInputs(plugin, definition.inputs, Object.fromEntries(before.map((entry) => [entry.key, entry.plugin.outputs ?? {}])), `services.${key}`);
}

export async function loadServices(loaded: LoadedSuiteConfig, plugins: PluginLoader, keys: readonly string[]): Promise<LoadedService[]> {
  const result: LoadedService[] = [];
  for (const key of keys) {
    const definition = loaded.config.services[key];
    const component = await plugins.loadService(definition, `services.${key}`, serviceContext(loaded, key, preflightArtifacts), Object.keys(definition.inputs));
    validateServiceInputs(component.plugin, key, definition, result.map((entry) => ({ key: entry.key, plugin: entry.component.plugin })));
    result.push(Object.freeze({ key, definition, component }));
  }
  return result;
}

/** A suite's `target` names a source-identity output of a service the suite starts. */
export function assertSourceIdentityTarget(loaded: LoadedSuiteConfig, services: readonly LoadedService[]): void {
  const target = loaded.config.target;
  if (target && services.find((entry) => entry.key === target.service)?.component.plugin.outputs?.[target.output]?.id !== sourceIdentityContract.id) {
    throw new JourneyConfigError("target must reference a source-identity output of a selected service");
  }
}

/**
 * Explicit shutdown: every service stops what it persisted, dependents first, under the release policy of a run:
 * each stop in its own `cleanupTimeoutMs` window, and a dependency waits while a dependent's stop still runs.
 * Options are neither interpolated nor parsed and no service is created, but inputs are still checked.
 */
async function stopConfiguredServices(loaded: LoadedSuiteConfig, keys: readonly string[]): Promise<void> {
  const plugins = pluginLoader(loaded.path, loaded.env);
  const resolved: Readonly<{ key: string; definition: ServiceConfig; plugin: ServicePlugin }>[] = [];
  for (const key of keys) {
    const definition = loaded.config.services[key];
    const plugin = await plugins.resolve("service", definition.use, `services.${key}`);
    validateServiceInputs(plugin, key, definition, resolved);
    resolved.push({ key, definition, plugin });
  }
  // Every selected service is active until its stop settles.
  const states = new Map(resolved.map(({ key }) => [key, Object.assign(createServiceLifecycleState(), { active: true })]));
  const dependents = buildDependentsMap(resolved);
  const settlement = await withResourceScope({ cleanupTimeoutMs: loaded.config.cleanupTimeoutMs }, async (owner) => {
    for (const { key, plugin } of resolved) {
      owner.defer(`services.${key}`, () => releaseWithBarrier(key, () => stopConfiguredService(loaded, key, plugin), owner, states, dependents));
    }
  });
  if (settlement.kind === "failed") throw settlement.error;
  if (settlement.disposition.kind === "unknown") {
    const errors = settlement.disposition.errors;
    throw new AggregateError(errors, `Stopping configured services failed: ${errors.map((error) => `${error.name}: ${error.message}`).join("; ")}`);
  }
}

async function stopConfiguredService(loaded: LoadedSuiteConfig, key: string, plugin: ServicePlugin): Promise<void> {
  try { await plugin.stopConfigured?.(serviceContext(loaded, key, preflightArtifacts)); }
  catch (error) { throw new Error(`services.${key}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }); }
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

/**
 * One service's configured options with environment references resolved, for tools that check a service
 * target without loading or starting the service.
 */
export async function configuredServiceOptions(
  path: string, service: string, options: Readonly<{ env?: Environment }> = {}
): Promise<ComponentConfig["options"]> {
  const loaded = await loadSuiteConfig(path, options.env);
  const raw = loaded.config.services[service]?.options;
  if (!raw) throw new Error(`${path} is missing services.${service}.options`);
  return interpolate(raw, loaded.env, `services.${service}.options`);
}

/** Explicit management always selects the dependency closure; successful up leaves owned resources running. */
export async function runConfiguredServices(path: string, action: "up" | "down", options: ServicesOptions = {}): Promise<void> {
  const loaded = await loadSuiteConfig(path, options.env, action !== "down");
  const keys = orderServices(loaded.config.services, options.service === undefined ? undefined : [options.service]);
  if (action === "down") return stopConfiguredServices(loaded, keys);
  const directory = serviceDiagnosticsDirectory(loaded, options.outputDir);
  const services = await loadServices(loaded, pluginLoader(loaded.path, loaded.env), keys);
  // A failed start releases what already started; a successful one leaves every service running.
  await withAcquisitionScope({ signal: options.signal, cleanupTimeoutMs: loaded.config.cleanupTimeoutMs }, (owner) => startServices(owner, services, {
    start: (entry, values) => startService(entry, loaded, values, directory, options.signal),
    release: (service) => releaseService(service)
  })).catch((error: unknown) => {
    throw new Error(`Service startup failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  });
}
