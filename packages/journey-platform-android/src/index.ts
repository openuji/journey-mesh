import type {
  JourneyPlanOperation,
  TransitionPlanOperation
} from "@openuji/journey-execution-model";

import { contract, interfaceContract, knownFields, nonemptyString, plainObject, recordOf, safeInteger } from "@openuji/journey-plugin";

/** Executors and clients that both declare this contract can be combined. */
export const androidClientContract = contract<AndroidJourneyClient>(
  "@openuji/journey-platform-android/client/v1",
  interfaceContract<AndroidJourneyClient>("AndroidJourneyClient", {
    requiredStrings: ["name"],
    optionalStrings: ["version"],
    requiredMethods: ["resolveEntry", "resolveTransitionValue"]
  })
);

/** A built, installable APK. `path` is runtime-only and never belongs in a run record. */
export type AndroidApk = Readonly<{ path: string; sha256: string; package: string; versionCode: number; versionName: string }>;
function parseAndroidApk(value: unknown): AndroidApk {
  const item = plainObject(value, "AndroidApk");
  knownFields(item, ["path", "sha256", "package", "versionCode", "versionName"], "AndroidApk");
  return Object.freeze({
    path: nonemptyString(item.path, "AndroidApk.path"),
    sha256: nonemptyString(item.sha256, "AndroidApk.sha256"),
    package: nonemptyString(item.package, "AndroidApk.package"),
    versionCode: safeInteger(item.versionCode, "AndroidApk.versionCode", 0),
    versionName: nonemptyString(item.versionName, "AndroidApk.versionName")
  });
}
export const androidApkContract = contract<AndroidApk>("@openuji/android-apk/v1", parseAndroidApk);

/** Booted devices by the names a mesh gives them. */
export type AndroidDevice = Readonly<{ udid: string; avd: string; api: number }>;
export type AndroidDevices = Readonly<Record<string, AndroidDevice>>;
function parseAndroidDevice(value: unknown, label: string): AndroidDevice {
  const item = plainObject(value, label);
  knownFields(item, ["udid", "avd", "api"], label);
  return Object.freeze({
    udid: nonemptyString(item.udid, `${label}.udid`),
    avd: nonemptyString(item.avd, `${label}.avd`),
    api: safeInteger(item.api, `${label}.api`, 1)
  });
}
export const androidDevicesContract = contract<AndroidDevices>(
  "@openuji/android-devices/v1",
  recordOf(parseAndroidDevice, "AndroidDevices")
);

export type AndroidApplicationEntryTarget = Readonly<{
  kind: "application";
}>;

export type AndroidDeepLinkEntryTarget = Readonly<{
  kind: "deep-link";
  url: string;
}>;

export type AndroidEntryTarget = AndroidApplicationEntryTarget | AndroidDeepLinkEntryTarget;

/**
 * An Android client is a deterministic application binding. Device allocation,
 * installation state, application lifecycle, and platform UI belong to Appium.
 */
export type AndroidJourneyClient = Readonly<{
  name: string;
  version?: string;
  resolveEntry(operation: JourneyPlanOperation): AndroidEntryTarget;
  resolveTransitionValue(operation: TransitionPlanOperation): string | undefined;
}>;

export function androidApplicationEntryTarget(): AndroidApplicationEntryTarget {
  return Object.freeze({ kind: "application" });
}

export function androidDeepLinkEntryTarget(url: string): AndroidDeepLinkEntryTarget {
  return Object.freeze({ kind: "deep-link", url });
}
