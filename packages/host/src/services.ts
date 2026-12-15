import { immutableSnapshot } from "@journey-mesh/core";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { serviceLifecycle, sourceIdentityContract, type JourneyArtifactStore, type ServiceBinding, type ServiceAcquisition, type ObservationPublisher, type ServicePlugin } from "@journey-mesh/plugin";
import { withEvidenceWorkspace, type RunWorkspace } from "@journey-mesh/run-record/node";
import { errorToJourneyRunError, withResourceScope, type JourneyEnvironment, type JourneyRunError, type LateCompensationFailure, type ResourceOwner, type ResourceScope, type ResourceScopeSettlement } from "@journey-mesh/runner";
import { interpolate, loadSuiteConfig, JourneyConfigError, type Environment, type LoadedSuiteConfig } from "./config/load.js";
import type { ComponentConfig, ServiceConfig } from "./config/schema.js";
import { resolveInputs, validateInputs, type ServiceContracts, type ServiceValues } from "./inputs.js";
import { pluginContext, preflightArtifacts } from "./plugins/context.js";
import { type LoadedServicePlugin, type PluginLoader } from "./plugins/loader.js";

export type LoadedService = Readonly<{ key: string; definition: ServiceConfig; component: LoadedServicePlugin }>;

export function serviceContext(loaded: LoadedSuiteConfig, key: string, artifacts: JourneyArtifactStore, observations?: ObservationPublisher, mode?: "manual") {
  return pluginContext({ configPath: loaded.path, env: loaded.env, testId: "service", componentId: `services.${key}`, artifacts, observations, mode });
}

type ServiceRuntime = Readonly<{
  loaded: LoadedSuiteConfig;
  signal?: AbortSignal;
  mode?: "manual";
  usage: ServiceUsage;
  store(key: string): JourneyArtifactStore;
  publisher?(key: string): ObservationPublisher;
  bound?(key: string, binding: ServiceBinding): void;
}>;

/** Tracks actual work even after its caller stops waiting. Each use covers its transitive dependencies. */
export class ServiceUsage {
  private readonly active = new Set<{ label: string; services: readonly string[] }>();
  constructor(private readonly services: LoadedSuiteConfig["config"]["services"]) {}

  async during<T>(label: string, keys: readonly string[], work: () => T | Promise<T>): Promise<T> {
    const use = { label, services: orderServices(this.services, keys) };
    this.active.add(use);
    try { return await work(); }
    finally { this.active.delete(use); }
  }

  assertReleasable(key: string) {
    const blocker = [...this.active].find((use) => use.services.includes(key));
    if (!blocker) return;
    this.active.add({ label: `services.${key}`, services: orderServices(this.services, [key]) });
    throw new Error(`services.${key} release unconfirmed while ${blocker.label} is active`);
  }

  environment(environment: JourneyEnvironment, keys: readonly string[]): JourneyEnvironment {
    return {
      ...(environment.setup && { setup: (context, owner) => this.during("environment setup", keys, () =>
        environment.setup!(context, this.fixtureOwner(owner, keys))) }),
      ...(environment.teardown && { teardown: (input) => this.during("environment teardown", keys, () => environment.teardown!(input)) }),
      ...(environment.verifyEffect && { verifyEffect: (input) => this.during("environment effect verification", keys, () => environment.verifyEffect!(input)) })
    };
  }

  /** A fixture can leave a nested allocation or disposal running after setup itself has settled. */
  private fixtureOwner(owner: ResourceOwner, keys: readonly string[]): ResourceOwner {
    return {
      acquire: (label, allocate, dispose) => owner.acquire(label,
        () => this.during(label, keys, allocate), (resource) => this.during(label, keys, () => dispose(resource))),
      defer: (label, dispose) => owner.defer(label, (signal) => this.during(label, keys, () => dispose(signal))),
      unconfirmed: owner.unconfirmed
    };
  }
}

function releaseService(key: string, acquisition: ServiceAcquisition, usage: ServiceUsage, observations?: ObservationPublisher) {
  usage.assertReleasable(key);
  return usage.during(`services.${key}`, [key], async () => {
    await observations?.publish(serviceLifecycle, { phase: "releasing" });
    try { await acquisition.release(); }
    catch (error) { await observations?.publish(serviceLifecycle, { phase: "failed" }); throw error; }
    await observations?.publish(serviceLifecycle, { phase: "released" });
  });
}

export async function startServices(scope: ResourceScope, entries: readonly LoadedService[], runtime: ServiceRuntime): Promise<ServiceValues> {
  const { usage } = runtime;
  let values: ServiceValues = {};
  for (const entry of entries) {
    const { key } = entry;
    const label = `services.${key}`;
    const publisher = runtime.publisher?.(key);
    const context = serviceContext(runtime.loaded, key, runtime.store(key), publisher, runtime.mode);
    const inputs = resolveInputs(entry.definition.inputs, values, entry.component.plugin, label);
    const service = await scope.run(label, () => usage.during(label, [key], () => entry.component.create({ inputs }, context)));
    const request = { signal: runtime.signal, cleanupTimeoutMs: runtime.loaded.config.cleanupTimeoutMs };
    await publisher?.publish(serviceLifecycle, { phase: "starting" });
    try {
      const binding = "acquire" in service
        ? await scope.acquire(label, () => usage.during(label, [key], () => service.acquire(request)),
          (lease) => releaseService(key, lease, usage, publisher))
        : await scope.run(label, () => usage.during(label, [key], () => service.resolve(request)));
      if ("acquire" in service && typeof (binding as ServiceAcquisition)?.release !== "function") {
        throw new Error("Managed service must return a release handle");
      }
      const outputs = serviceOutputs(entry, binding);
      values = Object.freeze({ ...values, [key]: outputs });
      runtime.bound?.(key, binding);
    } catch (error) {
      await publisher?.publish(serviceLifecycle, { phase: "failed" });
      throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    await publisher?.publish(serviceLifecycle, { phase: "ready" });
  }
  return values;
}

function validateAccess(key: string, access: unknown): void {
  if (access === undefined) return;
  if (!Array.isArray(access) || !access.every((line) => typeof line === "string" && !/[\x00-\x1f\x7f]/.test(line))) {
    throw new Error(`services.${key} access details must be printable lines`);
  }
}

export function serviceOutputs(entry: LoadedService, lease: ServiceBinding): Readonly<Record<string, unknown>> {
  if (!lease || !lease.outputs || typeof lease.outputs !== "object" || Array.isArray(lease.outputs)) {
    throw new Error(`services.${entry.key} did not return service outputs`);
  }
  validateAccess(entry.key, lease.access);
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

/** What the services promise to whatever is bound to them. */
export const outputContracts = (services: readonly LoadedService[]): ServiceContracts =>
  Object.fromEntries(services.map(({ key, component }) => [key, component.plugin.outputs ?? {}]));

/** Default warning handler for workspace/service cleanup errors. */
export const defaultOnCleanupError = (error: unknown): void => console.warn(errorToJourneyRunError(error).message);

export const unknownDispositionMessage = (prefix: string, testId: string): string =>
  `${prefix ? `${prefix} stopped` : "Stopped"} after test ${testId}: resource disposal is unknown; shared resources cannot be reused`;

/** What went wrong in a scope that held services: its work, and any release that was not confirmed. */
export const scopeErrors = (settlement: ResourceScopeSettlement<unknown>): readonly JourneyRunError[] => [
  ...(settlement.kind === "failed" ? [errorToJourneyRunError(settlement.error)] : []),
  ...(settlement.disposition.kind === "unknown" ? settlement.disposition.errors : [])
];

/** Run `work` inside a temporary evidence workspace and resource scope, returning collected scope errors. */
export function withServiceWorkspace<T>(
  loaded: LoadedSuiteConfig,
  options: Readonly<{ signal?: AbortSignal; onCleanupError?: (error: unknown) => void; onLateCompensationError: (failure: LateCompensationFailure) => void }>,
  work: (workspace: RunWorkspace, scope: ResourceScope, usage: ServiceUsage) => Promise<void>,
  finish: (errors: readonly JourneyRunError[]) => T
): Promise<T> {
  const { cleanupTimeoutMs } = loaded.config;
  const onCleanupError = options.onCleanupError ?? defaultOnCleanupError;
  return withEvidenceWorkspace(tmpdir(), async (_directory, workspace) => {
    const usage = new ServiceUsage(loaded.config.services);
    const settlement = await withResourceScope({
      signal: options.signal, cleanupTimeoutMs, onLateCompensationError: options.onLateCompensationError
    }, (scope) => work(workspace, scope, usage));
    return finish(scopeErrors(settlement));
  }, { sealTimeoutMs: cleanupTimeoutMs, onCleanupError });
}

/** Order and load the requested services, returning them alongside their declared output contracts. */
export async function loadBoundServices(
  loaded: LoadedSuiteConfig, plugins: PluginLoader, keys: readonly string[], mode?: "manual", cache?: Map<string, LoadedService>
): Promise<Readonly<{ services: LoadedService[]; contracts: ServiceContracts }>> {
  const services = await loadServices(loaded, plugins, orderServices(loaded.config.services, keys), mode, cache);
  return { services, contracts: outputContracts(services) };
}

export async function loadServices(
  loaded: LoadedSuiteConfig,
  plugins: PluginLoader,
  keys: readonly string[],
  mode?: "manual",
  cache?: Map<string, LoadedService>
): Promise<LoadedService[]> {
  const result: LoadedService[] = [];
  for (const key of keys) {
    const cached = cache?.get(key);
    if (cached) { result.push(cached); continue; }
    const definition = loaded.config.services[key];
    const component = await plugins.loadService(definition, `services.${key}`, serviceContext(loaded, key, preflightArtifacts, undefined, mode), Object.keys(definition.inputs));
    validateServiceInputs(component.plugin, key, definition, result.map((entry) => ({ key: entry.key, plugin: entry.component.plugin })));
    const entry = Object.freeze({ key, definition, component });
    cache?.set(key, entry);
    result.push(entry);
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

export function outputDirectory(loaded: LoadedSuiteConfig, override?: string): string {
  return override ?? resolve(dirname(loaded.path), loaded.config.outputDir ?? "test-results");
}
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
