import { dirname } from "node:path";
import { defineServicePlugin, knownOptions, type Contract } from "@journey-mesh/plugin";
import { releaseOnce } from "@journey-mesh/plugin/node";
import { appiumServerContract } from "../server.js";
import { appiumDown, appiumServerUp, type AppiumRuntime } from "./server-lifecycle.js";

export function appiumServicePlugin<D extends Readonly<Record<string, { udid: string }>>>(runtime: AppiumRuntime, devices: Contract<D>) {
  return defineServicePlugin({
    kind: "service", inputs: { devices }, outputs: { server: appiumServerContract },
    parse(options) {
      knownOptions(options, ["port"]);
      const port = Number(options.port ?? runtime.defaultPort);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("port must be an integer from 1 through 65535");
      return { port };
    },
    structureInputs: () => ({}),
    create({ port }, context, { inputs }) {
      return { name: runtime.name, async acquire({ signal }) {
        const root = dirname(context.configPath);
        const server = await appiumServerUp(runtime, { root, port, environment: context.env, devices: Object.values(inputs.devices).map((d) => d.udid), abortSignal: signal });
        return { outputs: { server: { url: server.url } }, provenance: { port }, release: releaseOnce(() => appiumDown({ root, state: server })) };
      } };
    }
  });
}
