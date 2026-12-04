import { dirname, resolve } from "node:path";
import { defineServicePlugin, type JourneyPluginContext, type JourneyService } from "@openuji/journey-plugin";
import {
  ownershipPath, publishText, releaseRecorded, releaseText, startOwnedResource, textPublication,
  type OwnedResource, type OwnedStart, type ServiceOutputs, type TextPublication
} from "@openuji/journey-plugin/node";
import { androidDevicesContract, type AndroidDevice } from "@openuji/journey-platform-android";
import {
  androidDeviceRunning, androidUp, parseAndroidPool, releaseAndroidDevice, type AndroidAcquisition, type AndroidPool
} from "@openuji/journey-toolkit-android";

/** Each configured device name with what was acquired for it, in acquisition order. */
type PoolDevices = readonly (readonly [name: string, device: AndroidAcquisition])[];
type PoolResource = Readonly<{ devices: PoolDevices; publication?: TextPublication }>;
type PoolPorts = Readonly<{ up: typeof androidUp; release: typeof releaseAndroidDevice; running: typeof androidDeviceRunning }>;

const toolkit: PoolPorts = Object.freeze({ up: androidUp, release: releaseAndroidDevice, running: androidDeviceRunning });

export const journeyMeshPlugin = defineServicePlugin({
  kind: "service", outputs: { devices: androidDevicesContract },
  parse(options, context) { return { root: dirname(context.configPath), pool: parseAndroidPool(options) }; },
  create({ root, pool }, context) { return androidPoolService(root, pool, context); },
  stopConfigured: (context: JourneyPluginContext) => releaseRecorded(ownershipPath(context.configPath, context.componentId), poolResource(toolkit))
});

/** The Android device pool, under the ownership protocol: a pool another acquisition runs is borrowed, never restarted. */
export function androidPoolService(root: string, pool: AndroidPool, context: JourneyPluginContext, ports: Partial<PoolPorts> = {}): JourneyService {
  const use: PoolPorts = { ...toolkit, ...ports };
  const path = ownershipPath(context.configPath, context.componentId);
  return Object.freeze({
    name: "android",
    start: ({ signal }) => startOwnedResource(path, poolResource(use), {
      borrow: async (resource) => poolOutputs(pool, recordedFor(pool, resource.devices, path)),
      acquire: () => acquirePool(root, pool, use, signal)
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

async function acquirePool(root: string, pool: AndroidPool, ports: PoolPorts, signal: AbortSignal | undefined): Promise<OwnedStart<PoolResource>> {
  let devices: PoolDevices = Object.freeze([]);
  let publication: TextPublication | undefined;
  try {
    for (const [name, target] of Object.entries(pool.targets)) {
      signal?.throwIfAborted();
      devices = Object.freeze([...devices, Object.freeze([name, await ports.up({ root, target, signal })] as const)]);
    }
    if (pool.environmentFile) publication = await publishText(resolve(root, ".runtime/android.env"), `ANDROID_UDID=${devices[0]![1].serial}\n`);
    return Object.freeze({ resource: Object.freeze({ devices, ...(publication ? { publication } : {}) }), ...poolOutputs(pool, devices) });
  } catch (error) {
    try { await releasePool({ devices, ...(publication ? { publication } : {}) }, ports.release); }
    catch (cleanup) { throw new AggregateError([error, cleanup], "Android pool startup and cleanup failed"); }
    throw error;
  }
}

/** Outputs and provenance come from the configuration and the recorded devices alike, whoever owns them. */
function poolOutputs(pool: AndroidPool, devices: PoolDevices): ServiceOutputs {
  const output = (name: string, device: AndroidAcquisition): AndroidDevice => Object.freeze({ udid: device.serial, avd: device.avd, api: pool.targets[name]!.api });
  return Object.freeze({
    outputs: { devices: Object.freeze(Object.fromEntries(devices.map(([name, device]) => [name, output(name, device)]))) },
    provenance: Object.fromEntries(Object.entries(pool.targets).map(([name, target]) => [name, { avd: target.avd, api: target.api, deviceProfile: target.deviceProfile }]))
  });
}

/** A recorded pool serves this configuration only when it holds the same devices under the same names. */
function recordedFor(pool: AndroidPool, devices: PoolDevices, path: string): PoolDevices {
  const configured = Object.entries(pool.targets).map(([name, target]) => `${name}=${target.avd}`).join(", ");
  const recorded = devices.map(([name, device]) => `${name}=${device.avd}`).join(", ");
  if (recorded !== configured) throw new Error(`The Android device pool recorded in ${path} runs ${recorded}, not the configured ${configured}; stop it with journey-mesh services down`);
  return devices;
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
