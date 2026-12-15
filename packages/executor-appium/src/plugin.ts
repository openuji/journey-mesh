import { verifyInstalledApk, verifyApkChecksum } from "@journey-mesh/toolkit-android/installation";
import { androidApkContract, androidDevicesContract, androidClientContract, type AndroidApk, type AndroidDevices } from "@journey-mesh/platform-android";
import { defineExecutorPlugin, knownOptions, optionsObject, positiveNumber, requiredString, type ExecutorDependencies, type JourneyPluginContext } from "@journey-mesh/plugin";
import { ensureApk } from "./application.js";
import { appiumAndroidObservationContract } from "./observation-contract.js";
import { appiumExecutor, appiumMaterialisingExecutor, validateAppiumDecision, validateAppiumOperation, type AppiumExecutorOptions } from "./index.js";
import { defaultAppiumPolicies } from "./materialisation/policies/touch-navigation.js";
import type { NativeInteractionPolicy } from "./materialisation/policy.js";
import {
  appiumConnection, appiumEndpoint, assertLocalAppiumDevices, installationEvidence, nativeMaterialisationInputs,
  parseAppiumDevices, parseNativeMaterialisation, resolveAppiumDevices, resolveNativePolicy,
  type AppiumDeviceSource, type NativePolicySelection
} from "./plugin-options.js";
import { appiumServerContract, type AppiumServer } from "./server.js";

const android = Object.freeze({ id: "android", artifactLabel: "APK" });

/** A pinned download, or the `application` input (e.g. an APK built from a pull request). */
type ApplicationSource = Readonly<{ kind: "pinned"; apk: string; url: string; sha256: string }> | Readonly<{ kind: "input" }>;
type AndroidPluginSettings = Readonly<{
  application: Readonly<{ package: string; activity: string; source: ApplicationSource }>;
  devices: Readonly<Record<string, AppiumDeviceSource>>;
  endpoint?: string;
  assertionTimeoutMs: number;
  pollIntervalMs: number;
  materialisation: NativePolicySelection;
}>;

function parseApplication(options: Record<string, unknown>, inputs: readonly string[], resolvePath: (path: string) => string) {
  const raw = optionsObject(options.application, "application");
  knownOptions(raw, ["package", "activity", "apk", "url", "sha256"]);
  const identity = { package: requiredString(raw.package, "application.package"), activity: requiredString(raw.activity, "application.activity") };
  if (inputs.includes("application")) {
    for (const key of ["apk", "url", "sha256"]) if (raw[key] !== undefined) throw new Error(`application.${key} conflicts with the application input`);
    if (options.apk !== undefined || options.apkDirectory !== undefined) throw new Error("apk and apkDirectory conflict with the application input");
    return { ...identity, source: Object.freeze({ kind: "input" }) as ApplicationSource };
  }
  const apk = requiredString(raw.apk, "application.apk");
  return { ...identity, source: Object.freeze({
    kind: "pinned", url: requiredString(raw.url, "application.url"), sha256: requiredString(raw.sha256, "application.sha256"),
    apk: resolvePath(typeof options.apk === "string" && options.apk ? options.apk : `${requiredString(options.apkDirectory, "apkDirectory")}/${apk}`)
  }) as ApplicationSource };
}

function androidRuntimeOptions(
  { endpoint: url, application, devices, assertionTimeoutMs, pollIntervalMs }: AndroidPluginSettings,
  context: JourneyPluginContext,
  { client, observers, inputs }: ExecutorDependencies<AppiumExecutorOptions["client"], NonNullable<AppiumExecutorOptions["executionObservers"]>[number]>
): AppiumExecutorOptions {
  if (!client) throw new Error("Appium requires a client");
  const { source } = application;
  const built = source.kind === "input" ? inputs.application as AndroidApk : undefined;
  if (source.kind === "input" && !built) throw new Error("Missing application input");
  if (built && built.package !== application.package) throw new Error(`The application input is ${built.package}, not ${application.package}`);
  const pool = inputs.devices as AndroidDevices | undefined;
  const resolvedDevices = resolveAppiumDevices(devices, pool);
  const serverUrl = appiumEndpoint((inputs.server as AppiumServer | undefined)?.url ?? url);
  if (built) assertLocalAppiumDevices(android, serverUrl, resolvedDevices, pool);
  const prepare = async (signal?: AbortSignal) => {
    if (source.kind === "pinned") await ensureApk({ path: source.apk, url: source.url, sha256: source.sha256, signal });
    else await verifyApkChecksum(built!);
  };
  return {
    client, executionObservers: observers, assertionTimeoutMs, pollIntervalMs, prepare,
    application: { apk: built?.path ?? (source as Extract<ApplicationSource, { kind: "pinned" }>).apk, package: application.package, activity: application.activity },
    devices: resolvedDevices, connection: appiumConnection(serverUrl), preserveApkSignature: !!built,
    ...(built ? { verifyInstallation: installationEvidence(android, context, (udid, signal) => verifyInstalledApk(built, udid, { signal, env: { ...process.env, ...context.env } })) } : {})
  };
}

/**
 * Inputs are optional: `application` replaces the pinned APK download, `server` the endpoint, and
 * `devices` lets a touchpoint name a booted device instead of a UDID. Projects may supply custom native policies.
 */
export function appiumAndroidExecutorPlugin(policies: Readonly<Record<string, NativeInteractionPolicy>> = defaultAppiumPolicies) {
  return defineExecutorPlugin({
    kind: "executor", observationContract: appiumAndroidObservationContract, clientContract: androidClientContract,
    optionalInputs: { application: androidApkContract, server: appiumServerContract, devices: androidDevicesContract },
    parse(options, context, { names } = { names: [] }): AndroidPluginSettings {
      knownOptions(options, ["endpoint", "assertionTimeoutMs", "pollIntervalMs", "application", "apkDirectory", "apk", "devices", "materialisation"]);
      const application = parseApplication(options, names, context.resolvePath);
      const devices = parseAppiumDevices(options, names);
      for (const operation of context.operations) if (!devices[operation.touchpointId]) throw new Error(`Missing device for touchpoint ${operation.touchpointId}`);
      if (names.includes("server") && options.endpoint !== undefined) throw new Error("endpoint conflicts with the server input");
      return {
        application, devices,
        ...(names.includes("server") ? {} : { endpoint: appiumEndpoint(options.endpoint ?? "http://127.0.0.1:4723/").href }),
        assertionTimeoutMs: positiveNumber(options.assertionTimeoutMs, 60_000),
        pollIntervalMs: positiveNumber(options.pollIntervalMs, 200),
        materialisation: parseNativeMaterialisation(options.materialisation, policies)
      };
    },
    validateOperations(_settings, context, { client, selections }) {
      if (!client) throw new Error("Appium requires a client");
      const open = context.mode === "materialise";
      for (const operation of context.operations) validateAppiumOperation(operation, { open });
      for (const { operation, decision } of selections ?? []) validateAppiumDecision(operation, decision);
    },
    create(settings, context, dependencies) {
      return appiumExecutor(androidRuntimeOptions(settings, context, dependencies));
    },
    materialisation: {
      inputs: ({ materialisation, application }) => nativeMaterialisationInputs(materialisation, policies, {
        provider: "appium-android", package: application.package, activity: application.activity
      }),
      create: (settings, context, dependencies) =>
        appiumMaterialisingExecutor(androidRuntimeOptions(settings, context, dependencies), resolveNativePolicy(settings.materialisation, policies))
    }
  });
}

export const journeyMeshPlugin = appiumAndroidExecutorPlugin();
