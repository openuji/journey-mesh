import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { defineServicePlugin, knownOptions, type Contract, type JourneyPluginContext, type StartedService } from "@openuji/journey-plugin";
import {
  ownershipPath, publishText, releaseRecorded, releaseText, startOwnedResource, textPublication,
  type OwnedResource, type OwnedStart, type ServiceOutputs, type TextPublication
} from "@openuji/journey-plugin/node";
import { appiumServerContract } from "../server.js";
import {
  appiumDevicesUp, appiumDown, appiumReady, appiumServerUp, appiumState,
  type AppiumDownOptions, type AppiumRuntime, type AppiumState, type AppiumUpOptions
} from "./server-lifecycle.js";

type Devices = Readonly<Record<string, Readonly<{ udid: string }>>>;
/** A line `KEY=value` in a file under the configuration's `.runtime/`. */
type RuntimeFileEntry = Readonly<{ file: string; key: string }>;

/** What one platform's Appium service runs, reads and publishes. */
export type AppiumService<D extends Devices> = Readonly<{
  runtime: AppiumRuntime;
  devices: Contract<D>;
  /** The device a platform service recorded, for a configuration without the devices input. */
  recordedDevice: RuntimeFileEntry;
  missingDeviceMessage: string;
  /** Where the started server's URL is published for scripts. */
  publication: RuntimeFileEntry;
}>;

/** The recorded server and the publication of its URL, which a server still starting has not made yet. */
type AppiumResource = Readonly<{ server: AppiumState; publication?: TextPublication }>;

/** How a server start runs its processes and checks; tests replace them. */
export type AppiumPorts = Omit<AppiumUpOptions, "root" | "port" | "devices" | "abortSignal" | "onStarted">;

function optionPort(value: unknown): number | undefined {
  if (value === undefined || value === "") return undefined;
  const port = typeof value === "string" ? Number(value) : value;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("port must be an integer from 1 through 65535");
  return port;
}

/** The UDIDs of the devices input, or else the one device recorded in the platform service's file. */
async function deviceUdids<D extends Devices>(service: AppiumService<D>, root: string, devices: D | undefined): Promise<readonly string[]> {
  if (devices) return Object.values(devices).map((device) => device.udid);
  const recorded = await readFile(resolve(root, ".runtime", service.recordedDevice.file), "utf8");
  return [recorded.match(new RegExp(`^${service.recordedDevice.key}=(.+)$`, "m"))?.[1] ?? ""];
}

/** The service plugin that manages one platform's local Appium server, owns what it starts and publishes its URL. */
export function appiumServicePlugin<D extends Devices>(service: AppiumService<D>) {
  return defineServicePlugin({
    kind: "service",
    optionalInputs: { devices: service.devices },
    outputs: { server: appiumServerContract },
    parse(options, context) {
      knownOptions(options, ["port"]);
      // Resolve relative to the YAML config's own directory, not the invoking shell's cwd.
      return { root: dirname(context.configPath), port: optionPort(options.port) };
    },
    create({ root, port }, context, { inputs }) {
      return Object.freeze({
        name: service.runtime.name,
        async start({ signal }) {
          const devices = await deviceUdids(service, root, inputs.devices);
          if (devices.some((id) => !id)) throw new Error(service.missingDeviceMessage);
          const path = ownershipPath(context.configPath, context.componentId);
          return startAppiumServer(service.runtime, service.publication, path, { root, devices, abortSignal: signal, ...(port ? { port } : {}) });
        }
      });
    },
    stopConfigured: (context: JourneyPluginContext) => stopAppiumServer(service.runtime, ownershipPath(context.configPath, context.componentId), { root: dirname(context.configPath) })
  });
}

/**
 * Starts one platform's Appium server under the ownership protocol of the record at `path`: a recorded server that
 * still runs as Appium is reused when it was started on the same port for the same devices and answers; otherwise a
 * server is started, recorded and its URL published.
 */
export async function startAppiumServer(
  runtime: AppiumRuntime,
  publication: RuntimeFileEntry,
  path: string,
  start: Readonly<{ root: string; port?: number; devices: readonly string[]; abortSignal?: AbortSignal }>,
  ports: AppiumPorts = {}
): Promise<StartedService> {
  const options: AppiumUpOptions & { root: string; port: number } = { ...ports, ...start, port: start.port ?? runtime.defaultPort };
  return startOwnedResource(path, appiumResource(runtime, options), {
    config: { port: options.port, devices: start.devices },
    reuse: (resource) => reuseServer(runtime, resource.server, options),
    acquire: (note) => acquireServer(runtime, publication, options, note)
  });
}

/** Explicit shutdown: stops the server the record at `path` names and withdraws its published URL. */
export async function stopAppiumServer(runtime: AppiumRuntime, path: string, ports: Omit<AppiumDownOptions, "state"> = {}): Promise<void> {
  await releaseRecorded(path, appiumResource(runtime, ports));
}

function appiumResource(runtime: AppiumRuntime, options: Omit<AppiumDownOptions, "state">): OwnedResource<AppiumResource> {
  return Object.freeze({
    label: runtime.label,
    decode: decodeAppium,
    running: async ({ server }: AppiumResource) => [await appiumState(server, options)],
    release: async ({ server, publication }: AppiumResource) => {
      await appiumDown({ ...options, state: server });
      if (publication) await releaseText(publication);
    }
  });
}

async function reuseServer(runtime: AppiumRuntime, server: AppiumState, options: AppiumUpOptions): Promise<ServiceOutputs> {
  await appiumDevicesUp(runtime, options);
  if (!await (options.ready ?? appiumReady)(server.url)) throw new Error(`Recorded ${runtime.label} process ${server.pid} is running but not ready; ${runtime.notReadyHint}`);
  (options.log ?? console.log)(`[${runtime.logTag}:up] Reuse ${server.url} (pid ${server.pid})`);
  return serverOutputs(server);
}

/** Starts the server, noting it as soon as its process is spawned, then publishes its URL and notes that. */
async function acquireServer(
  runtime: AppiumRuntime,
  publication: RuntimeFileEntry,
  options: AppiumUpOptions & { root: string },
  note: (resource: AppiumResource) => Promise<void>
): Promise<OwnedStart<AppiumResource>> {
  const server = await appiumServerUp(runtime, { ...options, onStarted: (started) => note({ server: started }) });
  const published = await publishText(resolve(options.root, ".runtime", publication.file), `${publication.key}=${server.url}\n`);
  const resource = Object.freeze({ server, publication: published });
  await note(resource);
  return Object.freeze({ resource, ...serverOutputs(server) });
}

/** The same outputs and provenance whoever owns the server. */
const serverOutputs = (server: AppiumState): ServiceOutputs => Object.freeze({ outputs: { server: { url: server.url } }, provenance: { port: server.port } });

function decodeAppium(value: unknown): AppiumResource | undefined {
  const { server, publication } = (value ?? {}) as { server?: unknown; publication?: unknown };
  const published = publication === undefined ? undefined : textPublication(publication);
  const { pid, port, url, logPath, appiumHome } = (server ?? {}) as Partial<Record<keyof AppiumState, unknown>>;
  if ((publication !== undefined && !published) || !Number.isInteger(pid) || !Number.isInteger(port) || ![url, logPath, appiumHome].every((field) => typeof field === "string")) return undefined;
  return Object.freeze({ server: Object.freeze({ pid, port, url, logPath, appiumHome } as AppiumState), ...(published ? { publication: published } : {}) });
}
