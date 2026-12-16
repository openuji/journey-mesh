import { verifyInstalledApk, verifyApkChecksum } from "@journey-mesh/toolkit-android/installation";
import { androidApkContract, androidDevicesContract, androidClientContract, type AndroidApk } from "@journey-mesh/platform-android";
import { defineExecutorPlugin, knownOptions, optionsObject, requiredString, type ExecutorDependencies, type JourneyPluginContext } from "@journey-mesh/plugin";
import { ensureApk } from "./application.js";
import { appiumAndroidObservationContract } from "./observation-contract.js";
import { appiumExecutor, appiumMaterialisingExecutor, validateAppiumDecision, validateAppiumOperation, validateAppiumRequirement, type AppiumExecutorOptions } from "./index.js";
import { touchNavigationPolicy } from "./materialisation/policies/touch-navigation.js";
import { describeNativeNode } from "./materialisation/recognition.js";
import {
  nativeMaterialisationInputs, nativePolicyMap, parseCommonAppiumOptions, resolveNativePolicy, resolveNativeRuntime, validateAppiumContext,
  type AppiumPluginOptions, type CommonAppiumSettings
} from "./plugin-options.js";
import { appiumServerContract } from "./server.js";

export type * from "./materialisation/policy.js";
export { describeNativeNode, touchNavigationPolicy };

const android = Object.freeze({ id: "android", artifactLabel: "APK" });
type ApplicationSource = Readonly<{ kind: "pinned"; apk: string; url: string; sha256: string }> | Readonly<{ kind: "input" }>;
type AndroidPluginSettings = CommonAppiumSettings & Readonly<{ application: Readonly<{ package: string; activity: string; source: ApplicationSource }> }>;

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
  settings: AndroidPluginSettings, context: JourneyPluginContext,
  dependencies: ExecutorDependencies<AppiumExecutorOptions["client"], NonNullable<AppiumExecutorOptions["executionObservers"]>[number]>
): AppiumExecutorOptions {
  const { application } = settings;
  const { source } = application;
  const { built, common } = resolveNativeRuntime<typeof dependencies.client, typeof dependencies.observers[number], AndroidApk>(
    android, "Appium", settings, context, dependencies, source.kind === "input",
    (apk) => { if (apk.package !== application.package) throw new Error(`The application input is ${apk.package}, not ${application.package}`); },
    (apk, udid, signal) => verifyInstalledApk(apk, udid, { signal, env: { ...process.env, ...context.env } })
  );
  return {
    ...common, preserveApkSignature: !!built,
    application: { apk: built?.path ?? (source as Extract<ApplicationSource, { kind: "pinned" }>).apk, package: application.package, activity: application.activity },
    prepare: async (signal) => source.kind === "pinned" ? ensureApk({ path: source.apk, url: source.url, sha256: source.sha256, signal }) : verifyApkChecksum(built!)
  };
}

/** Android Appium executor plugin. Projects may supply additional native interaction policies via `policies`. */
export function appiumAndroidExecutorPlugin({ policies: own = [] }: AppiumPluginOptions = {}) {
  const policies = nativePolicyMap(own);
  return defineExecutorPlugin({
    kind: "executor", observationContract: appiumAndroidObservationContract, clientContract: androidClientContract,
    optionalInputs: { application: androidApkContract, server: appiumServerContract, devices: androidDevicesContract },
    parse: (options, context, { names } = { names: [] }): AndroidPluginSettings => ({
      ...parseCommonAppiumOptions(options, context, names, "http://127.0.0.1:4723/", ["apkDirectory", "apk"], policies),
      application: parseApplication(options, names, context.resolvePath)
    }),
    validateOperations: (_settings, context, { client, selections }) =>
      validateAppiumContext("Appium", context, client, selections, validateAppiumOperation, validateAppiumRequirement, validateAppiumDecision),
    create: (settings, context, dependencies) => appiumExecutor(androidRuntimeOptions(settings, context, dependencies)),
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
