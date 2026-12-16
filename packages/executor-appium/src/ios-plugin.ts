import { verifyAppBundleChecksum, verifyInstalledIosApp } from "@journey-mesh/toolkit-ios/installation";
import { bundleSha256 } from "@journey-mesh/toolkit-ios";
import { iosAppContract, iosClientContract, iosDevicesContract, type IosAppBundle } from "@journey-mesh/platform-ios";
import { defineExecutorPlugin, knownOptions, optionalString, optionsObject, requiredString, type ExecutorDependencies, type JourneyPluginContext } from "@journey-mesh/plugin";
import { appiumIosExecutor, appiumIosMaterialisingExecutor, validateAppiumIosDecision, validateAppiumIosOperation, validateAppiumIosRequirement, type AppiumIosExecutorOptions } from "./ios.js";
import { touchNavigationPolicy } from "./materialisation/policies/touch-navigation.js";
import { describeNativeNode } from "./materialisation/recognition.js";
import { appiumIosObservationContract } from "./observation-contract.js";
import {
  nativeMaterialisationInputs, nativePolicyMap, parseCommonAppiumOptions, resolveNativePolicy, resolveNativeRuntime, validateAppiumContext,
  type AppiumPluginOptions, type CommonAppiumSettings
} from "./plugin-options.js";
import { appiumServerContract } from "./server.js";

export type * from "./materialisation/policy.js";
export { describeNativeNode, touchNavigationPolicy };

const ios = Object.freeze({ id: "ios", artifactLabel: "iOS app" });
type IosApplicationSource = Readonly<{ kind: "local"; app: string; sha256?: string }> | Readonly<{ kind: "input" }>;
type IosPluginSettings = CommonAppiumSettings & Readonly<{ application: Readonly<{ bundleId: string; source: IosApplicationSource }> }>;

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
    typeof options.app === "string" && options.app ? options.app
      : options.appDirectory !== undefined ? `${requiredString(options.appDirectory, "appDirectory")}/${appName}` : appName
  );
  const sha256 = optionalString(raw.sha256, "application.sha256");
  return { ...identity, source: Object.freeze({ kind: "local", app: resolvedApp, ...(sha256 ? { sha256 } : {}) }) as IosApplicationSource };
}

function iosRuntimeOptions(
  settings: IosPluginSettings, context: JourneyPluginContext,
  dependencies: ExecutorDependencies<AppiumIosExecutorOptions["client"], NonNullable<AppiumIosExecutorOptions["executionObservers"]>[number]>
): AppiumIosExecutorOptions {
  const { application } = settings;
  const { source } = application;
  const { built, common } = resolveNativeRuntime<typeof dependencies.client, typeof dependencies.observers[number], IosAppBundle>(
    ios, "Appium iOS", settings, context, dependencies, source.kind === "input",
    (app) => { if (app.bundleId !== application.bundleId) throw new Error(`The application input is ${app.bundleId}, not ${application.bundleId}`); },
    (app, udid, signal) => verifyInstalledIosApp(app, udid, { signal, env: { ...process.env, ...context.env } })
  );
  return {
    ...common,
    application: { app: built?.path ?? (source as Extract<IosApplicationSource, { kind: "local" }>).app, bundleId: application.bundleId },
    prepare: async (signal) => {
      signal?.throwIfAborted();
      if (source.kind === "input") { await verifyAppBundleChecksum(built!); return; }
      const digest = await bundleSha256(source.app);
      if (source.sha256 && digest !== source.sha256) throw new Error("iOS app bundle checksum does not match the pinned configuration");
    }
  };
}

/** iOS Appium executor plugin. Projects may supply additional native interaction policies via `policies`. */
export function appiumIosExecutorPlugin({ policies: own = [] }: AppiumPluginOptions = {}) {
  const policies = nativePolicyMap(own);
  return defineExecutorPlugin({
    kind: "executor", observationContract: appiumIosObservationContract, clientContract: iosClientContract,
    optionalInputs: { application: iosAppContract, server: appiumServerContract, devices: iosDevicesContract },
    parse: (options, context, { names } = { names: [] }): IosPluginSettings => ({
      ...parseCommonAppiumOptions(options, context, names, "http://127.0.0.1:4725/", ["appDirectory", "app"], policies),
      application: parseApplication(options, names, context.resolvePath)
    }),
    validateOperations: (_settings, context, { client, selections }) =>
      validateAppiumContext("Appium iOS", context, client, selections, validateAppiumIosOperation, validateAppiumIosRequirement, validateAppiumIosDecision),
    create: (settings, context, dependencies) => appiumIosExecutor(iosRuntimeOptions(settings, context, dependencies)),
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
