import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { defineServicePlugin, serviceBinding } from "@journey-mesh/plugin";
import { acquirePool } from "@journey-mesh/plugin/node";
import { androidDevicesContract } from "@journey-mesh/platform-android";
import { androidUp, parseAndroidPool, releaseAndroidDevice } from "@journey-mesh/toolkit-android";

export const journeyMeshPlugin = defineServicePlugin({
  kind: "service", outputs: { devices: androidDevicesContract },
  parse(options) { return parseAndroidPool(options).targets; },
  structureInputs: (targets) => Object.fromEntries(Object.entries(targets).map(([name, target]) => [name, {
    api: target.api, deviceProfile: target.deviceProfile ?? null, locale: target.locale ?? null, requiredPackages: target.requiredPackages ?? []
  }])),
  create(targets, context) {
    const root = dirname(context.configPath);
    const environment = { ...process.env, ...context.env };
    return { name: "android", async acquire({ signal, cleanupTimeoutMs = 30_000 }) {
      return acquirePool(targets, async (_name, target) => {
        signal?.throwIfAborted();
        const avdHome = await mkdtemp(join(tmpdir(), "journey-avd-"));
        const avd = `${target.avd}-${randomUUID()}`;
        try {
          const device = await androidUp({ root, target: { ...target, avd }, avdHome, signal, environment,
            display: context.mode === "manual" ? "window" : "headless" });
          return { device, avdHome, binding: { udid: device.serial, avd, api: target.api } };
        } catch (error) {
          if (!(error instanceof AggregateError)) await rm(avdHome, { recursive: true, force: true });
          throw error;
        }
      }, async ({ device, avdHome }) => {
        await releaseAndroidDevice(device, { environment });
        await rm(avdHome, { recursive: true, force: true });
      }, (members) => {
        const devices = Object.fromEntries(Object.entries(members).map(([name, member]) => [name, member.binding]));
        return serviceBinding({ devices }, undefined, Object.entries(devices).map(([name, device]) => `${name} ${device.udid}`));
      }, cleanupTimeoutMs);
    } };
  }
});
