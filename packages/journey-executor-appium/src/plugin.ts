import { verifyInstalledApk, verifyApkChecksum } from "@openuji/journey-toolkit-android/installation";
import { androidApkContract, androidDevicesContract, androidClientContract, type AndroidApk, type AndroidDevices } from "@openuji/journey-platform-android";
import { defineExecutorPlugin, knownOptions, optionsObject, positiveNumber, requiredString } from "@openuji/journey-plugin";
import { ensureApk } from "./application.js";
import { appiumAndroidObservationContract } from "./observation-contract.js";
import { appiumExecutor, validateAppiumDecision, validateAppiumOperation } from "./index.js";
import { appiumConnection, appiumEndpoint, assertLocalAppiumDevices, installationEvidence, parseAppiumDevices, resolveAppiumDevices } from "./plugin-options.js";
import { appiumServerContract, type AppiumServer } from "./server.js";

const android = Object.freeze({ id: "android", artifactLabel: "APK" });

/** A pinned download, or the `application` input (e.g. an APK built from a pull request). */
type ApplicationSource = Readonly<{ kind: "pinned"; apk: string; url: string; sha256: string }> | Readonly<{ kind: "input" }>;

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

/**
 * Inputs are optional: `application` replaces the pinned APK download, `server` the endpoint, and
 * `devices` lets a touchpoint name a booted device instead of a UDID. All resolve when the first execution starts.
 */
export const journeyMeshPlugin = defineExecutorPlugin({
  kind: "executor", observationContract: appiumAndroidObservationContract, clientContract: androidClientContract,
  optionalInputs: { application: androidApkContract, server: appiumServerContract, devices: androidDevicesContract },
  parse(options, context, { names } = { names: [] }) {
    knownOptions(options, ["endpoint", "assertionTimeoutMs", "pollIntervalMs", "application", "apkDirectory", "apk", "devices"]);
    const application = parseApplication(options, names, context.resolvePath);
    const devices = parseAppiumDevices(options, names);
    for (const operation of context.operations) if (!devices[operation.touchpointId]) throw new Error(`Missing device for touchpoint ${operation.touchpointId}`);
    if (names.includes("server") && options.endpoint !== undefined) throw new Error("endpoint conflicts with the server input");
    return {
      application, devices,
      ...(names.includes("server") ? {} : { endpoint: appiumEndpoint(options.endpoint ?? "http://127.0.0.1:4723/").href }),
      assertionTimeoutMs: positiveNumber(options.assertionTimeoutMs, 60_000),
      pollIntervalMs: positiveNumber(options.pollIntervalMs, 200)
    };
  },
  validateOperations(_settings, context, { client, selections }) {
    if (!client) throw new Error("Appium requires a client");
    for (const operation of context.operations) validateAppiumOperation(operation);
    for (const { operation, decision } of selections ?? []) validateAppiumDecision(operation, decision);
  },
  create({ endpoint: url, application, devices, assertionTimeoutMs, pollIntervalMs }, context, { client, observers, inputs }) {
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
    return appiumExecutor({
      client, executionObservers: observers, assertionTimeoutMs, pollIntervalMs, prepare,
      application: { apk: built?.path ?? (source as Extract<ApplicationSource, { kind: "pinned" }>).apk, package: application.package, activity: application.activity },
      devices: resolvedDevices, connection: appiumConnection(serverUrl), preserveApkSignature: !!built,
      ...(built ? { verifyInstallation: installationEvidence(android, context, (udid, signal) => verifyInstalledApk(built, udid, { signal, env: { ...process.env, ...context.env } })) } : {})
    });
  }
});
