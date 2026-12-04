import type {
  JourneyPlanOperation,
  TransitionPlanOperation
} from "@openuji/journey-execution-model";

import { contract, interfaceContract, knownFields, nonemptyString, plainObject, recordOf } from "@openuji/journey-plugin";

/** Executors and clients that both declare this contract can be combined. */
export const iosClientContract = contract<IosJourneyClient>(
  "@openuji/journey-platform-ios/client/v1",
  interfaceContract<IosJourneyClient>("IosJourneyClient", {
    requiredStrings: ["name"],
    optionalStrings: ["version"],
    requiredMethods: ["resolveEntry", "resolveTransitionValue"]
  })
);

/** A built, installable iOS simulator `.app` bundle. `path` is runtime-only and never belongs in a run record. */
export type IosAppBundle = Readonly<{
  path: string;
  sha256: string;
  bundleId: string;
  bundleVersion: string;
  bundleShortVersionString: string;
}>;
function parseIosAppBundle(value: unknown): IosAppBundle {
  const item = plainObject(value, "IosAppBundle");
  knownFields(item, ["path", "sha256", "bundleId", "bundleVersion", "bundleShortVersionString"], "IosAppBundle");
  return Object.freeze({
    path: nonemptyString(item.path, "IosAppBundle.path"),
    sha256: nonemptyString(item.sha256, "IosAppBundle.sha256"),
    bundleId: nonemptyString(item.bundleId, "IosAppBundle.bundleId"),
    bundleVersion: nonemptyString(item.bundleVersion, "IosAppBundle.bundleVersion"),
    bundleShortVersionString: nonemptyString(item.bundleShortVersionString, "IosAppBundle.bundleShortVersionString")
  });
}
export const iosAppContract = contract<IosAppBundle>("@openuji/ios-app/v1", parseIosAppBundle);

/** Booted simulator devices by the names a mesh gives them. */
export type IosDevice = Readonly<{
  udid: string;
  simulator: string;
  deviceType: string;
  runtime: string;
  platformVersion: string;
}>;
export type IosDevices = Readonly<Record<string, IosDevice>>;
function parseIosDevice(value: unknown, label: string): IosDevice {
  const item = plainObject(value, label);
  knownFields(item, ["udid", "simulator", "deviceType", "runtime", "platformVersion"], label);
  return Object.freeze({
    udid: nonemptyString(item.udid, `${label}.udid`),
    simulator: nonemptyString(item.simulator, `${label}.simulator`),
    deviceType: nonemptyString(item.deviceType, `${label}.deviceType`),
    runtime: nonemptyString(item.runtime, `${label}.runtime`),
    platformVersion: nonemptyString(item.platformVersion, `${label}.platformVersion`)
  });
}
export const iosDevicesContract = contract<IosDevices>(
  "@openuji/ios-devices/v1",
  recordOf(parseIosDevice, "IosDevices")
);

export type IosApplicationEntryTarget = Readonly<{
  kind: "application";
}>;

export type IosDeepLinkEntryTarget = Readonly<{
  kind: "deep-link";
  url: string;
}>;

export type IosEntryTarget = IosApplicationEntryTarget | IosDeepLinkEntryTarget;

/**
 * An iOS client is a deterministic application binding. Simulator allocation,
 * installation state, application lifecycle, and platform UI belong to Appium.
 */
export type IosJourneyClient = Readonly<{
  name: string;
  version?: string;
  resolveEntry(operation: JourneyPlanOperation): IosEntryTarget;
  resolveTransitionValue(operation: TransitionPlanOperation): string | undefined;
}>;

export function iosApplicationEntryTarget(): IosApplicationEntryTarget {
  return Object.freeze({ kind: "application" });
}

export function iosDeepLinkEntryTarget(url: string): IosDeepLinkEntryTarget {
  return Object.freeze({ kind: "deep-link", url });
}
