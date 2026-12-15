import { verifyAppBundleChecksum, verifyInstalledIosApp } from "@journey-mesh/toolkit-ios/installation";
import { bundleSha256 } from "@journey-mesh/toolkit-ios";
import { iosAppContract, iosClientContract, iosDevicesContract, type IosAppBundle, type IosDevices } from "@journey-mesh/platform-ios";
import { defineExecutorPlugin, knownOptions, optionalString, optionsObject, positiveNumber, requiredString, type ExecutorDependencies, type JourneyPluginContext } from "@journey-mesh/plugin";
import { appiumIosExecutor, appiumIosMaterialisingExecutor, validateAppiumIosDecision, validateAppiumIosOperation, type AppiumIosExecutorOptions } from "./ios.js";
import { defaultAppiumPolicies } from "./materialisation/policies/touch-navigation.js";
import type { NativeInteractionPolicy } from "./materialisation/policy.js";
import { appiumIosObservationContract } from "./observation-contract.js";
import {
  appiumConnection, appiumEndpoint, assertLocalAppiumDevices, installationEvidence, nativeMaterialisationInputs,
  parseAppiumDevices, parseNativeMaterialisation, resolveAppiumDevices, resolveNativePolicy,
  type AppiumDeviceSource, type NativePolicySelection
} from "./plugin-options.js";
import { appiumServerContract, type AppiumServer } from "./server.js";

const ios = Object.freeze({ id: "ios", artifactLabel: "iOS app" });

type IosApplicationSource =
  | Readonly<{ kind: "local"; app: string; sha256?: string }>
  | Readonly<{ kind: "input" }>;
type IosPluginSettings = Readonly<{
  application: Readonly<{ bundleId: string; source: IosApplicationSource }>;
  devices: Readonly<Record<string, AppiumDeviceSource>>;
  endpoint?: string;
  assertionTimeoutMs: number;
  pollIntervalMs: number;
  materialisation: NativePolicySelection;
}>;

function parseApplication(options: Record<string, unknown>, inputs: readonly string[], resolvePath: (path: string) => string) {
  const raw = optionsObject(options.application, "application");
  knownOptions(raw, ["bundleId", "app", "sha256"]);
  const identity = { bundleId: requiredString(raw.bundleId, "application.bundleId") };
  if (inputs.includes("application")) {
    for (const key of ["app", "sha256"]) if (raw[key] !== undefined) throw new Error(`application.${key} conflicts with the application input`);
    if (options.app !== undefined || options.appDirectory !== undefined) throw new Error("app and appDirectory conflict with the application input");
    return { ...identity, source: Object.freeze({ kind: "input" }) as IosApplicationSource };
  }
  const appName = requiredString(raw.app, "application.app");
  const resolvedApp = resolvePath(
    typeof options.app === "string" && options.app
      ? options.app
      : options.appDirectory !== undefined
        ? `${requiredString(options.appDirectory, "appDirectory")}/${appName}`
        : appName
  );
  const sha256 = optionalString(raw.sha256, "application.sha256");
  return {
    ...identity,
    source: Object.freeze({ kind: "local", app: resolvedApp, ...(sha256 ? { sha256 } : {}) }) as IosApplicationSource
  };
}

function iosRuntimeOptions(
  { endpoint: url, application, devices, assertionTimeoutMs, pollIntervalMs }: IosPluginSettings,
  context: JourneyPluginContext,
  { client, observers, inputs }: ExecutorDependencies<AppiumIosExecutorOptions["client"], NonNullable<AppiumIosExecutorOptions["executionObservers"]>[number]>
): AppiumIosExecutorOptions {
  if (!client) throw new Error("Appium iOS requires a client");
  const { source } = application;
  const built = source.kind === "input" ? inputs.application as IosAppBundle : undefined;
  if (source.kind === "input" && !built) throw new Error("Missing application input");
  if (built && built.bundleId !== application.bundleId) {
    throw new Error(`The application input is ${built.bundleId}, not ${application.bundleId}`);
  }
  const pool = inputs.devices as IosDevices | undefined;
  const resolvedDevices = resolveAppiumDevices(devices, pool);
  const serverUrl = appiumEndpoint((inputs.server as AppiumServer | undefined)?.url ?? url);
  if (built) assertLocalAppiumDevices(ios, serverUrl, resolvedDevices, pool);
  const prepare = async (signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (source.kind === "local") {
      const digest = await bundleSha256(source.app);
      if (source.sha256 && digest !== source.sha256) {
        throw new Error("iOS app bundle checksum does not match the pinned configuration");
      }
    } else {
      await verifyAppBundleChecksum(built!);
    }
  };
  return {
    client,
    executionObservers: observers,
    assertionTimeoutMs,
    pollIntervalMs,
    prepare,
    application: {
      app: built?.path ?? (source as Extract<IosApplicationSource, { kind: "local" }>).app,
      bundleId: application.bundleId
    },
    devices: resolvedDevices,
    connection: appiumConnection(serverUrl),
    ...(built ? { verifyInstallation: installationEvidence(ios, context, (udid, signal) => verifyInstalledIosApp(built, udid, { signal, env: { ...process.env, ...context.env } })) } : {})
  };
}

/** Projects may supply custom native policies through this factory. */
export function appiumIosExecutorPlugin(policies: Readonly<Record<string, NativeInteractionPolicy>> = defaultAppiumPolicies) {
  return defineExecutorPlugin({
    kind: "executor",
    observationContract: appiumIosObservationContract,
    clientContract: iosClientContract,
    optionalInputs: { application: iosAppContract, server: appiumServerContract, devices: iosDevicesContract },
    parse(options, context, { names } = { names: [] }): IosPluginSettings {
      knownOptions(options, ["endpoint", "assertionTimeoutMs", "pollIntervalMs", "application", "appDirectory", "app", "devices", "materialisation"]);
      const application = parseApplication(options, names, context.resolvePath);
      const devices = parseAppiumDevices(options, names);
      for (const operation of context.operations) if (!devices[operation.touchpointId]) throw new Error(`Missing device for touchpoint ${operation.touchpointId}`);
      if (names.includes("server") && options.endpoint !== undefined) throw new Error("endpoint conflicts with the server input");
      return {
        application,
        devices,
        ...(names.includes("server") ? {} : { endpoint: appiumEndpoint(options.endpoint ?? "http://127.0.0.1:4725/").href }),
        assertionTimeoutMs: positiveNumber(options.assertionTimeoutMs, 60_000),
        pollIntervalMs: positiveNumber(options.pollIntervalMs, 200),
        materialisation: parseNativeMaterialisation(options.materialisation, policies)
      };
    },
    validateOperations(_settings, context, { client, selections }) {
      if (!client) throw new Error("Appium iOS requires a client");
      const open = context.mode === "materialise";
      for (const operation of context.operations) validateAppiumIosOperation(operation, { open });
      for (const { operation, decision } of selections ?? []) validateAppiumIosDecision(operation, decision);
    },
    create(settings, context, dependencies) {
      return appiumIosExecutor(iosRuntimeOptions(settings, context, dependencies));
    },
    materialisation: {
      inputs: ({ materialisation, application }) => nativeMaterialisationInputs(materialisation, policies, {
        provider: "appium-ios", bundleId: application.bundleId
      }),
      create: (settings, context, dependencies) =>
        appiumIosMaterialisingExecutor(iosRuntimeOptions(settings, context, dependencies), resolveNativePolicy(settings.materialisation, policies))
    }
  });
}

export const journeyMeshPlugin = appiumIosExecutorPlugin();
