import { dirname, resolve } from "node:path";
import { defineServicePlugin, type JourneyPluginContext, type JourneyService } from "@openuji/journey-plugin";
import {
  ownershipPath, publishText, releaseRecorded, releaseText, startOwnedResource, textPublication,
  type OwnedResource, type OwnedStart, type ServiceOutputs, type TextPublication
} from "@openuji/journey-plugin/node";
import { iosDevicesContract, type IosDevice } from "@openuji/journey-platform-ios";
import { iosSimulatorBooted, iosUp, parseIosPool, releaseIosDevice, type IosAcquisition, type IosPool } from "@openuji/journey-toolkit-ios";

/** Each configured simulator name with what was acquired for it, in acquisition order. */
type PoolDevices = readonly (readonly [name: string, device: IosAcquisition])[];
type PoolResource = Readonly<{ devices: PoolDevices; publication?: TextPublication }>;
type PoolPorts = Readonly<{ up: typeof iosUp; release: typeof releaseIosDevice; running: typeof iosSimulatorBooted }>;

const toolkit: PoolPorts = Object.freeze({ up: iosUp, release: releaseIosDevice, running: iosSimulatorBooted });

export const journeyMeshPlugin = defineServicePlugin({
  kind: "service",
  outputs: { devices: iosDevicesContract },
  parse(options, context) { return { root: dirname(context.configPath), pool: parseIosPool(options) }; },
  create({ root, pool }, context) { return iosPoolService(root, pool, context); },
  stopConfigured: (context: JourneyPluginContext) => releaseRecorded(ownershipPath(context.configPath, context.componentId), poolResource(toolkit))
});

/** The iOS simulator pool, under the ownership protocol: a pool another acquisition runs is borrowed, never rebooted. */
export function iosPoolService(root: string, pool: IosPool, context: JourneyPluginContext, ports: Partial<PoolPorts> = {}): JourneyService {
  const use: PoolPorts = { ...toolkit, ...ports };
  const path = ownershipPath(context.configPath, context.componentId);
  return Object.freeze({
    name: "ios",
    start: ({ signal }) => startOwnedResource(path, poolResource(use), {
      borrow: async (resource) => poolOutputs(pool, recordedFor(pool, resource.devices, path)),
      acquire: () => acquirePool(root, pool, use, signal)
    })
  });
}

function poolResource(ports: PoolPorts): OwnedResource<PoolResource> {
  return Object.freeze({
    label: "iOS simulator pool",
    decode: decodePool,
    running: (resource: PoolResource) => Promise.all(resource.devices.map(([, device]) => ports.running(device))),
    release: (resource: PoolResource) => releasePool(resource, ports.release)
  });
}

async function acquirePool(root: string, pool: IosPool, ports: PoolPorts, signal: AbortSignal | undefined): Promise<OwnedStart<PoolResource>> {
  let devices: PoolDevices = Object.freeze([]);
  let publication: TextPublication | undefined;
  try {
    for (const [name, target] of Object.entries(pool.targets)) {
      signal?.throwIfAborted();
      devices = Object.freeze([...devices, Object.freeze([name, await ports.up({ root, target, signal })] as const)]);
    }
    if (pool.environmentFile) publication = await publishText(resolve(root, ".runtime/ios.env"), `IOS_UDID=${devices[0]![1].udid}\n`);
    return Object.freeze({ resource: Object.freeze({ devices, ...(publication ? { publication } : {}) }), ...poolOutputs(pool, devices) });
  } catch (error) {
    try { await releasePool({ devices, ...(publication ? { publication } : {}) }, ports.release); }
    catch (cleanup) { throw new AggregateError([error, cleanup], "iOS simulator pool startup and cleanup failed"); }
    throw error;
  }
}

/** Outputs and provenance come from the configuration and the recorded simulators alike, whoever owns them. */
function poolOutputs(pool: IosPool, devices: PoolDevices): ServiceOutputs {
  const output = ({ udid, simulator, deviceType, runtime, platformVersion }: IosAcquisition): IosDevice =>
    Object.freeze({ udid, simulator, deviceType, runtime, platformVersion });
  return Object.freeze({
    outputs: { devices: Object.freeze(Object.fromEntries(devices.map(([name, device]) => [name, output(device)]))) },
    provenance: Object.fromEntries(Object.entries(pool.targets).map(([name, target]) => [
      name,
      { simulator: target.simulator, deviceType: target.deviceType, runtime: target.runtime }
    ]))
  });
}

/** A recorded pool serves this configuration only when it holds the same simulators under the same names. */
function recordedFor(pool: IosPool, devices: PoolDevices, path: string): PoolDevices {
  const configured = Object.entries(pool.targets).map(([name, target]) => `${name}=${target.simulator}`).join(", ");
  const recorded = devices.map(([name, device]) => `${name}=${device.simulator}`).join(", ");
  if (recorded !== configured) throw new Error(`The iOS simulator pool recorded in ${path} runs ${recorded}, not the configured ${configured}; stop it with journey-mesh services down`);
  return devices;
}

async function releasePool(pool: PoolResource, release: PoolPorts["release"]): Promise<void> {
  const failures: unknown[] = [];
  for (const [, device] of [...pool.devices].reverse()) await release(device).catch((error: unknown) => { failures.push(error); });
  if (failures.length) throw new AggregateError(failures, "Stopping acquired iOS simulators failed");
  if (pool.publication) await releaseText(pool.publication);
}

function decodePool(value: unknown): PoolResource | undefined {
  const { devices, publication } = (value ?? {}) as { devices?: unknown; publication?: unknown };
  const published = publication === undefined ? undefined : textPublication(publication);
  if (!Array.isArray(devices) || !devices.every(recordedDevice) || (publication !== undefined && !published)) return undefined;
  return Object.freeze({ devices: devices as PoolDevices, ...(published ? { publication: published } : {}) });
}

function recordedDevice(entry: unknown): boolean {
  if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string") return false;
  const { udid, simulator, deviceType, runtime, platformVersion, owned } = (entry[1] ?? {}) as Partial<Record<keyof IosAcquisition, unknown>>;
  return [udid, simulator, deviceType, runtime, platformVersion].every((field) => typeof field === "string") && typeof owned === "boolean";
}
