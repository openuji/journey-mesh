import { knownOptions, optionalString, optionsObject, requiredString, type JourneyPluginContext, type MaterialisationInputs } from "@journey-mesh/plugin";
import type { AppiumConnection, AppiumDeviceConfig } from "./contracts.js";
import type { ConfiguredNativePolicy, NativeInteractionPolicy } from "./materialisation/policy.js";
import { touchNavigationPolicy } from "./materialisation/policies/touch-navigation.js";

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

export function appiumConnection(url: URL): AppiumConnection {
  return { hostname: url.hostname, port: Number(url.port || (url.protocol === "https:" ? 443 : 80)), protocol: url.protocol === "https:" ? "https" : "http", path: url.pathname };
}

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
  platform: AppiumPluginPlatform,
  context: JourneyPluginContext,
  inspect: (udid: string, signal?: AbortSignal) => Promise<Readonly<{ matches: boolean }>>
): InstallationCheck {
  return async ({ udid, execution, signal }) => {
    const evidence = await inspect(udid, signal);
    await context.artifacts.write({
      name: `${platform.id}-installation/${encodeURIComponent(execution.executionId)}/${encodeURIComponent(udid)}.json`,
      data: JSON.stringify(evidence, null, 2) + "\n",
      contentType: "application/json",
      format: `journey-mesh/${platform.id}-installation`,
      scope: { runId: execution.runId, executionId: execution.executionId, inputModeId: execution.inputMode.id }
    });
    if (!evidence.matches) throw new Error(`Installed ${platform.artifactLabel} differs from the built application on ${udid}`);
  };
}

/** JSON-serializable materialisation policy selection stored in parsed plugin settings. */
export type NativePolicySelection = Readonly<{ policy: string; options: unknown }>;

/** Parse executor `materialisation: { policy, options }` against the plugin's registered native policies. */
export function parseNativeMaterialisation(
  raw: unknown,
  policies: Readonly<Record<string, NativeInteractionPolicy>>
): NativePolicySelection {
  const section = raw === undefined ? {} : optionsObject(raw, "materialisation");
  knownOptions(section, ["policy", "options"]);
  const name = optionalString(section.policy, "materialisation.policy") ?? touchNavigationPolicy.name;
  const policy = Object.hasOwn(policies, name) ? policies[name] : undefined;
  if (!policy) throw new Error(`Unknown materialisation policy ${name}; available: ${Object.keys(policies).join(", ")}`);
  return Object.freeze({ policy: name, options: policy.parseOptions(section.options) });
}

export function resolveNativePolicy(
  selection: NativePolicySelection,
  policies: Readonly<Record<string, NativeInteractionPolicy>>
): ConfiguredNativePolicy {
  return Object.freeze({ policy: policies[selection.policy]!, options: selection.options });
}

export function nativeMaterialisationInputs(
  selection: NativePolicySelection,
  policies: Readonly<Record<string, NativeInteractionPolicy>>,
  platform: Readonly<Record<string, unknown>>
): MaterialisationInputs {
  const policy = policies[selection.policy]!;
  return {
    policy: { name: policy.name, version: policy.version, options: selection.options },
    platform
  };
}
