import { dirname, resolve } from "node:path";
import { defineServicePlugin, type JourneyPluginContext, type JourneyService } from "@openuji/journey-plugin";
import {
  deviceClaim, ownershipPath, publishText, releaseRecorded, releaseText, startOwnedResource, textPublication,
  type OwnedResource, type OwnedStart, type ServiceOutputs, type TextPublication
} from "@openuji/journey-plugin/node";
import { iosDevicesContract, type IosDevice } from "@openuji/journey-platform-ios";
import { iosSimulatorState, iosUp, parseIosPool, releaseIosDevice, type IosAcquisition, type IosPool } from "@openuji/journey-toolkit-ios";

/** Each configured simulator name with what was acquired for it, in acquisition order. */
type PoolDevices = readonly (readonly [name: string, device: IosAcquisition])[];
type PoolResource = Readonly<{ devices: PoolDevices; publication?: TextPublication }>;
type PoolPorts = Readonly<{ up: typeof iosUp; release: typeof releaseIosDevice; running: typeof iosSimulatorState }>;

const toolkit: PoolPorts = Object.freeze({ up: iosUp, release: releaseIosDevice, running: iosSimulatorState });

export const journeyMeshPlugin = defineServicePlugin({
  kind: "service",
  outputs: { devices: iosDevicesContract },
  parse(options, context) { return { root: dirname(context.configPath), pool: parseIosPool(options) }; },
  create({ root, pool }, context) { return iosPoolService(root, pool, context); },
  stopConfigured: (context: JourneyPluginContext) => releaseRecorded(ownershipPath(context.configPath, context.componentId), poolResource(toolkit))
});

/**
 * The iOS simulator pool, under the ownership protocol: a pool that runs under the same configuration is reused, never
 * rebooted. Each simulator is claimed machine-wide by name in `claimsDirectory` (by default `~/.journey-mesh/claims`),
 * because its UDID is known only once `iosUp` runs.
 */
export function iosPoolService(
  root: string,
  pool: IosPool,
  context: JourneyPluginContext,
  ports: Partial<PoolPorts> = {},
  claimsDirectory?: string
): JourneyService {
  const use: PoolPorts = { ...toolkit, ...ports };
  const path = ownershipPath(context.configPath, context.componentId);
  return Object.freeze({
    name: "ios",
    start: ({ signal }) => startOwnedResource(path, poolResource(use), {
      config: pool,
      claims: Object.values(pool.targets).map(({ simulator }) => deviceClaim(`Simulator ${simulator}`, `ios-simulator:${simulator}`, claimsDirectory)),
      reuse: async (resource) => poolOutputs(pool, resource.devices),
      acquire: (note) => acquirePool(root, pool, use, signal, note)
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

/** Starts each simulator in turn, noting each before its boot is requested and once it is up, then the environment file it publishes. */
async function acquirePool(
  root: string,
  pool: IosPool,
  ports: PoolPorts,
  signal: AbortSignal | undefined,
  note: (resource: PoolResource) => Promise<void>
): Promise<OwnedStart<PoolResource>> {
  let devices: PoolDevices = Object.freeze([]);
  const add = (name: string, device: IosAcquisition): PoolDevices => Object.freeze([...devices, Object.freeze([name, device] as const)]);
  for (const [name, target] of Object.entries(pool.targets)) {
    signal?.throwIfAborted();
    const device = await ports.up({ root, target, signal, onStarted: (started) => note({ devices: add(name, started) }) });
    devices = add(name, device);
    await note({ devices });
  }
  const resource: PoolResource = Object.freeze({ devices });
  if (!pool.environmentFile) return Object.freeze({ resource, ...poolOutputs(pool, devices) });
  const publication = await publishText(resolve(root, ".runtime/ios.env"), `IOS_UDID=${devices[0]![1].udid}\n`);
  await note({ devices, publication });
  return Object.freeze({ resource: Object.freeze({ devices, publication }), ...poolOutputs(pool, devices) });
}

/**
 * Outputs and provenance come from the configuration the pool was started with and its recorded simulators. A reuse has
 * checked that configuration equals this one.
 */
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
