import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { defineServicePlugin, knownOptions, startedService, type Contract, type JourneyPluginContext } from "@openuji/journey-plugin";
import { ownershipPath, publishText, readJsonRecord, releaseText, writeJsonRecord, type TextPublication } from "@openuji/journey-plugin/node";
import { appiumServerContract } from "../server.js";
import { appiumDown, type AppiumState, type AppiumUpOptions } from "./server-lifecycle.js";

type Devices = Readonly<Record<string, Readonly<{ udid: string }>>>;
/** A line `KEY=value` in a file under the configuration's `.runtime/`. */
type RuntimeFileEntry = Readonly<{ file: string; key: string }>;

/** What one platform's Appium service names, reads and publishes. */
export type AppiumService<D extends Devices> = Readonly<{
  name: string;
  /** Names the service in errors, e.g. `Appium iOS`. */
  label: string;
  devices: Contract<D>;
  /** The device a platform service recorded, for a configuration without the devices input. */
  recordedDevice: RuntimeFileEntry;
  missingDeviceMessage: string;
  /** Where the started server's URL is published for scripts. */
  publication: RuntimeFileEntry;
  up(options: AppiumUpOptions): Promise<AppiumState & { owned: boolean }>;
}>;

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
        name: service.name,
        async start({ signal }) {
          const udids = await deviceUdids(service, root, inputs.devices);
          if (udids.some((id) => !id)) throw new Error(service.missingDeviceMessage);
          const path = ownershipPath(context.configPath, context.componentId);
          const state = await service.up({ root, port, devices: udids, statePath: path, abortSignal: signal });
          if (!state.owned) return startedService({ server: { url: state.url } });
          let publication: TextPublication | undefined;
          const release = async () => {
            const recorded = await readJsonRecord<AppiumState>(path);
            if (!recorded || recorded.pid !== state.pid) return;
            await appiumDown({ root, statePath: path, state });
            if (publication) await releaseText(publication);
          };
          try {
            publication = await publishText(resolve(root, ".runtime", service.publication.file), `${service.publication.key}=${state.url}\n`);
            await writeJsonRecord(path, { ...state, publication });
            return startedService({ server: { url: state.url } }, { port: state.port }, release);
          } catch (error) {
            try { await release(); } catch (cleanup) { throw new AggregateError([error, cleanup], `${service.label} publication and cleanup failed`); }
            throw error;
          }
        }
      });
    },
    async stopConfigured(context: JourneyPluginContext) {
      const path = ownershipPath(context.configPath, context.componentId);
      const state = await readJsonRecord<AppiumState & { publication?: TextPublication }>(path);
      await appiumDown({ root: dirname(context.configPath), statePath: path });
      if (state?.publication) await releaseText(state.publication);
    }
  });
}
