import { sourceCheckoutContract, sourceIdentityContract } from "@openuji/journey-plugin";
import { appendFile } from "node:fs/promises";
export const journeyMeshPlugin = {
  kind: "service", inputs: { source: sourceCheckoutContract }, outputs: { identity: sourceIdentityContract },
  parse: (options) => options,
  create(options, context, { inputs }) {
    return { name: "install", async acquire() {
      await appendFile(context.resolvePath("events"), "install-up\n");
      if (options.fail) { await appendFile(context.resolvePath("events"), "install-down\n"); throw new Error("installation failed"); }
      return { outputs: { identity: { ...inputs.source.identity, version: "1.0" } }, release: async () => { await appendFile(context.resolvePath("events"), "install-down\n"); } };
    } };
  }
};
