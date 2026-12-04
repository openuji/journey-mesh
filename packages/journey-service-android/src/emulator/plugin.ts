import { dirname, resolve } from "node:path";
import { defineServicePlugin, type JourneyPluginContext, type JourneyService } from "@openuji/journey-plugin";
import {
  deviceClaim, ownershipPath, publishText, releaseRecorded, releaseText, startOwnedResource, textPublication,
  type OwnedResource, type OwnedStart, type ServiceOutputs, type TextPublication
} from "@openuji/journey-plugin/node";
import { androidDevicesContract, type AndroidDevice } from "@openuji/journey-platform-android";
import {
  androidDeviceState, androidUp, parseAndroidPool, releaseAndroidDevice, type AndroidAcquisition, type AndroidPool
} from "@openuji/journey-toolkit-android";

/** Each configured device name with what was acquired for it, in acquisition order. */
type PoolDevices = readonly (readonly [name: string, device: AndroidAcquisition])[];
type PoolResource = Readonly<{ devices: PoolDevices; publication?: TextPublication }>;
type PoolPorts = Readonly<{ up: typeof androidUp; release: typeof releaseAndroidDevice; running: typeof androidDeviceState }>;

const toolkit: PoolPorts = Object.freeze({ up: androidUp, release: releaseAndroidDevice, running: androidDeviceState });

export const journeyMeshPlugin = defineServicePlugin({
  kind: "service", outputs: { devices: androidDevicesContract },
  parse(options, context) { return { root: dirname(context.configPath), pool: parseAndroidPool(options) }; },
  create({ root, pool }, context) { return androidPoolService(root, pool, context); },
  stopConfigured: (context: JourneyPluginContext) => releaseRecorded(ownershipPath(context.configPath, context.componentId), poolResource(toolkit))
});

/**
 * The Android device pool, under the ownership protocol: a pool that runs under the same configuration is reused, never
 * restarted. Each AVD is claimed machine-wide in `claimsDirectory` (by default `~/.journey-mesh/claims`).
 */
export function androidPoolService(
  root: string,
  pool: AndroidPool,
  context: JourneyPluginContext,
  ports: Partial<PoolPorts> = {},
  claimsDirectory?: string
): JourneyService {
  const use: PoolPorts = { ...toolkit, ...ports };
  const path = ownershipPath(context.configPath, context.componentId);
  return Object.freeze({
    name: "android",
    start: ({ signal }) => startOwnedResource(path, poolResource(use), {
      config: pool,
      claims: Object.values(pool.targets).map(({ avd }) => deviceClaim(`AVD ${avd}`, `android-avd:${avd}`, claimsDirectory)),
      reuse: async (resource) => poolOutputs(pool, resource.devices),
      acquire: (note) => acquirePool(root, pool, use, signal, note)
    })
  });
}

function poolResource(ports: PoolPorts): OwnedResource<PoolResource> {
  return Object.freeze({
    label: "Android device pool",
    decode: decodePool,
    running: (resource: PoolResource) => Promise.all(resource.devices.map(([, device]) => ports.running(device))),
    release: (resource: PoolResource) => releasePool(resource, ports.release)
  });
}

/** Starts each device in turn, noting each as it is spawned and once it is up, then the environment file it publishes. */
async function acquirePool(
  root: string,
  pool: AndroidPool,
  ports: PoolPorts,
  signal: AbortSignal | undefined,
  note: (resource: PoolResource) => Promise<void>
): Promise<OwnedStart<PoolResource>> {
  let devices: PoolDevices = Object.freeze([]);
  const add = (name: string, device: AndroidAcquisition): PoolDevices => Object.freeze([...devices, Object.freeze([name, device] as const)]);
  for (const [name, target] of Object.entries(pool.targets)) {
    signal?.throwIfAborted();
    const device = await ports.up({ root, target, signal, onStarted: (started) => note({ devices: add(name, started) }) });
    devices = add(name, device);
    await note({ devices });
  }
  const resource: PoolResource = Object.freeze({ devices });
  if (!pool.environmentFile) return Object.freeze({ resource, ...poolOutputs(pool, devices) });
  const publication = await publishText(resolve(root, ".runtime/android.env"), `ANDROID_UDID=${devices[0]![1].serial}\n`);
  await note({ devices, publication });
  return Object.freeze({ resource: Object.freeze({ devices, publication }), ...poolOutputs(pool, devices) });
}

/**
 * Outputs and provenance come from the configuration the pool was started with and its recorded devices. A reuse has
 * checked that configuration equals this one.
 */
function poolOutputs(pool: AndroidPool, devices: PoolDevices): ServiceOutputs {
  const output = (name: string, device: AndroidAcquisition): AndroidDevice => Object.freeze({ udid: device.serial, avd: device.avd, api: pool.targets[name]!.api });
  return Object.freeze({
    outputs: { devices: Object.freeze(Object.fromEntries(devices.map(([name, device]) => [name, output(name, device)]))) },
    provenance: Object.fromEntries(Object.entries(pool.targets).map(([name, target]) => [name, { avd: target.avd, api: target.api, deviceProfile: target.deviceProfile }]))
  });
}

async function releasePool(pool: PoolResource, release: PoolPorts["release"]): Promise<void> {
  const failures: unknown[] = [];
  for (const [, device] of [...pool.devices].reverse()) await release(device).catch((error: unknown) => { failures.push(error); });
  if (failures.length) throw new AggregateError(failures, "Stopping acquired Android devices failed");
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
  const { serial, avd, image, sdk, pid, reversePorts } = (entry[1] ?? {}) as Partial<Record<keyof AndroidAcquisition, unknown>>;
  return [serial, avd, image, sdk].every((field) => typeof field === "string")
    && (pid === undefined || Number.isInteger(pid))
    && Array.isArray(reversePorts) && reversePorts.every(Number.isInteger);
}
