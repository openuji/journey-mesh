import {
  contextSteps, knownOptions, optionalString, optionsObject, positiveNumber, requiredString,
  type ExecutorDependencies, type JourneyConfigContext, type JourneyPluginContext, type MaterialisationInputs, type TransitionSelection
} from "@journey-mesh/plugin";
import type { InputModalityDecision, JourneyPlanOperation, RequiredMovement, TransitionPlanOperation } from "@journey-mesh/runner";
import type { AppiumConnection, AppiumDeviceConfig } from "./contracts.js";
import type { ConfiguredNativePolicy, NativeInteractionPolicy } from "./materialisation/policy.js";
import { touchNavigationPolicy } from "./materialisation/policies/touch-navigation.js";
import type { AppiumServer } from "./server.js";

/** What the executor plugins of one platform name in errors and in installation evidence. */
export type AppiumPluginPlatform = Readonly<{
  /** Names the evidence files and format, e.g. `android` in `journey-mesh/android-installation`. */
  id: string;
  /** Names the application artifact in errors, e.g. `APK`. */
  artifactLabel: string;
}>;

/** A touchpoint's device: a fixed UDID, or a named device of the `devices` input. */
export type AppiumDeviceSource = Readonly<{ udid?: string; device?: string; capabilities: Readonly<Record<string, unknown>> }>;
type BoundDevices = Readonly<Record<string, Readonly<{ udid: string }>>>;

export function appiumEndpoint(value: unknown): URL {
  if (typeof value !== "string") throw new Error("Appium endpoint must be an HTTP(S) URL");
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("Appium endpoint must be an HTTP(S) URL"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("Appium endpoint must be an HTTP(S) URL without credentials, query or fragment");
  }
  return url;
}

export const appiumConnection = (url: URL): AppiumConnection => ({
  hostname: url.hostname, port: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
  protocol: url.protocol === "https:" ? "https" : "http", path: url.pathname
});

export function parseAppiumDevices(options: Record<string, unknown>, inputs: readonly string[]): Readonly<Record<string, AppiumDeviceSource>> {
  return Object.freeze(Object.fromEntries(Object.entries(optionsObject(options.devices, "devices")).map(([id, value]) => {
    const device = optionsObject(value, `device ${id}`);
    knownOptions(device, ["udid", "device", "capabilities"]);
    if ((device.udid === undefined) === (device.device === undefined)) throw new Error(`device ${id} needs exactly one of udid or device`);
    if (device.device !== undefined && !inputs.includes("devices")) throw new Error(`device ${id}.device requires the devices input`);
    return [id, Object.freeze({
      ...(device.udid !== undefined ? { udid: requiredString(device.udid, `device ${id}.udid`) } : { device: requiredString(device.device, `device ${id}.device`) }),
      capabilities: optionsObject(device.capabilities ?? {}, `device ${id}.capabilities`)
    })];
  })));
}

/** Each touchpoint's device: its own UDID, or the UDID of the device it names in the `devices` input. */
export function resolveAppiumDevices(devices: Readonly<Record<string, AppiumDeviceSource>>, pool: BoundDevices | undefined): Record<string, AppiumDeviceConfig> {
  return Object.fromEntries(Object.entries(devices).map(([touchpoint, device]) => {
    const udid = device.udid ?? pool?.[device.device!]?.udid;
    if (!udid) throw new Error(`The devices input has no device ${device.device} for ${touchpoint}`);
    return [touchpoint, { udid, capabilities: device.capabilities }];
  }));
}

/** A built application is verified only through a local Appium, on devices of the bound `devices` input. */
export function assertLocalAppiumDevices(platform: AppiumPluginPlatform, server: URL, devices: Readonly<Record<string, AppiumDeviceConfig>>, pool: BoundDevices | undefined): void {
  if (!pool || !["localhost", "127.0.0.1", "[::1]"].includes(server.hostname)) {
    throw new Error(`Built ${platform.artifactLabel} verification requires local Appium and the bound devices input`);
  }
  if (Object.values(devices).some((device) => !Object.values(pool).some((managed) => managed.udid === device.udid))) {
    throw new Error(`Built ${platform.artifactLabel} devices must belong to the bound devices input`);
  }
}

type InstallationCheck = (input: Readonly<{ udid: string; execution: Readonly<{ runId: string; executionId: string; inputMode: Readonly<{ id: string }> }>; signal?: AbortSignal }>) => Promise<void>;

/** Records the installation evidence `inspect` collects on each device, then refuses an installation that differs from the built application. */
export function installationEvidence(
  platform: AppiumPluginPlatform, context: JourneyPluginContext, inspect: (udid: string, signal?: AbortSignal) => Promise<Readonly<{ matches: boolean }>>
): InstallationCheck {
  return async ({ udid, execution, signal }) => {
    const evidence = await inspect(udid, signal);
    await context.artifacts.write({
      name: `${platform.id}-installation/${encodeURIComponent(execution.executionId)}/${encodeURIComponent(udid)}.json`,
      data: JSON.stringify(evidence, null, 2) + "\n", contentType: "application/json", format: `journey-mesh/${platform.id}-installation`,
      scope: { runId: execution.runId, executionId: execution.executionId, inputModeId: execution.inputMode.id }
    });
    if (!evidence.matches) throw new Error(`Installed ${platform.artifactLabel} differs from the built application on ${udid}`);
  };
}

export type NativePolicySelection = Readonly<{ policy: string; options: unknown }>;
export type CommonAppiumSettings = Readonly<{
  devices: Readonly<Record<string, AppiumDeviceSource>>;
  endpoint?: string;
  assertionTimeoutMs: number;
  pollIntervalMs: number;
  materialisation: NativePolicySelection;
}>;
export type AppiumPluginOptions = Readonly<{ policies?: readonly NativeInteractionPolicy[] }>;

/** Build a name-indexed policy map including `touch-navigation`, rejecting duplicate names. */
export function nativePolicyMap(own: readonly NativeInteractionPolicy[] = []): ReadonlyMap<string, NativeInteractionPolicy> {
  const policies = new Map<string, NativeInteractionPolicy>();
  for (const policy of [touchNavigationPolicy, ...own]) {
    if (policies.has(policy.name)) throw new Error(`There is more than one interaction policy ${policy.name}`);
    policies.set(policy.name, policy);
  }
  return policies;
}

function parsePolicySelection(raw: unknown, policies: ReadonlyMap<string, NativeInteractionPolicy>): NativePolicySelection {
  const section = optionsObject(raw ?? {}, "materialisation");
  knownOptions(section, ["policy", "options"]);
  const name = optionalString(section.policy, "materialisation.policy") ?? touchNavigationPolicy.name;
  const policy = policies.get(name);
  if (!policy) throw new Error(`Unknown interaction policy ${name}; available: ${[...policies.keys()].join(", ")}`);
  try { return Object.freeze({ policy: name, options: policy.parse(optionsObject(section.options ?? {}, "materialisation.options")) }); }
  catch (error) { throw new Error(`Interaction policy ${name}: ${error instanceof Error ? error.message : "invalid options"}`); }
}

/** Parse the shared Appium executor options and verify every owned step's touchpoint has a device. */
export function parseCommonAppiumOptions(
  options: Record<string, unknown>, context: JourneyConfigContext, names: readonly string[],
  defaultEndpoint: string, extraKeys: readonly string[], policies: ReadonlyMap<string, NativeInteractionPolicy>
): CommonAppiumSettings {
  knownOptions(options, ["endpoint", "assertionTimeoutMs", "pollIntervalMs", "application", "devices", "materialisation", ...extraKeys]);
  const devices = parseAppiumDevices(options, names);
  for (const step of contextSteps(context)) if (!devices[step.touchpointId]) throw new Error(`Missing device for touchpoint ${step.touchpointId}`);
  if (names.includes("server") && options.endpoint !== undefined) throw new Error("endpoint conflicts with the server input");
  return {
    devices,
    ...(names.includes("server") ? {} : { endpoint: appiumEndpoint(options.endpoint ?? defaultEndpoint).href }),
    assertionTimeoutMs: positiveNumber(options.assertionTimeoutMs, 60_000),
    pollIntervalMs: positiveNumber(options.pollIntervalMs, 200),
    materialisation: parsePolicySelection(options.materialisation, policies)
  };
}

/** Resolve common runtime client, devices, Appium connection, and optional local installation check for Android and iOS. */
export function resolveNativeRuntime<C, O, B>(
  platform: AppiumPluginPlatform, label: string, settings: CommonAppiumSettings, context: JourneyPluginContext,
  { client, observers, inputs }: ExecutorDependencies<C, O>,
  expectInput: boolean,
  checkBuilt: (built: B) => void,
  inspectInstalled: (built: B, udid: string, signal?: AbortSignal) => Promise<Readonly<{ matches: boolean }>>
) {
  if (!client) throw new Error(`${label} requires a client`);
  const built = expectInput ? inputs.application as B | undefined : undefined;
  if (expectInput && !built) throw new Error("Missing application input");
  if (built) checkBuilt(built);
  const pool = inputs.devices as BoundDevices | undefined;
  const devices = resolveAppiumDevices(settings.devices, pool);
  const serverUrl = appiumEndpoint((inputs.server as AppiumServer | undefined)?.url ?? settings.endpoint);
  if (built) assertLocalAppiumDevices(platform, serverUrl, devices, pool);
  return {
    built,
    common: {
      client, executionObservers: observers, assertionTimeoutMs: settings.assertionTimeoutMs, pollIntervalMs: settings.pollIntervalMs,
      devices, connection: appiumConnection(serverUrl),
      ...(built ? { verifyInstallation: installationEvidence(platform, context, (udid, signal) => inspectInstalled(built, udid, signal)) } : {})
    }
  };
}

/** Validate owned executable operations, unresolved requirements, and preflight selections with no open bypass. */
export function validateAppiumContext(
  label: string, context: JourneyConfigContext, client: unknown, selections: readonly TransitionSelection[] | undefined,
  validateOperation: (operation: JourneyPlanOperation) => void, validateRequirement: (movement: RequiredMovement) => void,
  validateDecision: (operation: TransitionPlanOperation, decision: InputModalityDecision) => void
): void {
  if (!client) throw new Error(`${label} requires a client`);
  for (const operation of context.operations) validateOperation(operation);
  for (const requirement of context.requirements) validateRequirement(requirement);
  for (const { operation, decision } of selections ?? []) validateDecision(operation, decision);
}

export const resolveNativePolicy = (selection: NativePolicySelection, policies: ReadonlyMap<string, NativeInteractionPolicy>): ConfiguredNativePolicy =>
  Object.freeze({ policy: policies.get(selection.policy)!, options: selection.options });

export const nativeMaterialisationInputs = (
  selection: NativePolicySelection, policies: ReadonlyMap<string, NativeInteractionPolicy>, platform: Readonly<Record<string, unknown>>
): MaterialisationInputs => {
  const policy = policies.get(selection.policy)!;
  return { policy: { name: policy.name, version: policy.version, options: selection.options }, platform };
};
