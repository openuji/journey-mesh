import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { defineServicePlugin, serviceBinding } from "@journey-mesh/plugin";
import { acquirePool, runOwnedProcess } from "@journey-mesh/plugin/node";
import { iosDevicesContract } from "@journey-mesh/platform-ios";
import { iosUp, parseIosPool, releaseIosDevice } from "@journey-mesh/toolkit-ios";

export const journeyMeshPlugin = defineServicePlugin({
  kind: "service", outputs: { devices: iosDevicesContract },
  parse(options) { return parseIosPool(options).targets; },
  structureInputs: (targets) => Object.fromEntries(Object.entries(targets).map(([name, target]) => [name, {
    deviceType: target.deviceType, runtime: target.runtime, locale: target.locale ?? null
  }])),
  create(targets, context) {
    const root = dirname(context.configPath);
    return { name: "ios", async acquire({ signal, cleanupTimeoutMs = 30_000 }) {
      return acquirePool(targets, async (_name, target) => {
        signal?.throwIfAborted();
        const simulator = `${target.simulator}-${randomUUID()}`;
        const device = await iosUp({ root, target: { ...target, simulator }, signal, environment: context.env });
        try {
          if (context.mode === "manual") await runOwnedProcess("open", ["-a", "Simulator", "--args", "-CurrentDeviceUDID", device.udid], { signal });
          return { device, binding: { udid: device.udid, simulator, runtime: device.runtime, deviceType: device.deviceType, platformVersion: device.platformVersion } };
        } catch (error) {
          await releaseIosDevice(device);
          throw error;
        }
      }, async ({ device }) => {
        await releaseIosDevice(device);
      }, (members) => {
        const devices = Object.fromEntries(Object.entries(members).map(([name, member]) => [name, member.binding]));
        return serviceBinding({ devices }, undefined, Object.entries(devices).map(([name, device]) => `${name} ${device.udid}`));
      }, cleanupTimeoutMs);
    } };
  }
});
