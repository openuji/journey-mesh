import { dirname } from "node:path";
import { defineServicePlugin, knownOptions, requiredString, serviceBinding, stringArray } from "@journey-mesh/plugin";
import { composeCommand, composeStackContract, executeComposeCommand, validateComposeConfiguration } from "./compose.js";

/** Binds a caller-supplied Compose project after checking its declared services. */
export const journeyMeshPlugin = defineServicePlugin({
  kind: "service", outputs: { stack: composeStackContract },
  parse(options, context) {
    knownOptions(options, ["project", "composeFiles", "envFile", "services"]);
    const stack = { project: requiredString(options.project, "project"), services: stringArray(options.services, "services"),
      composeFiles: stringArray(options.composeFiles, "composeFiles").map((file) => context.resolvePath(file)),
      envFile: context.resolvePath(requiredString(options.envFile, "envFile")) };
    validateComposeConfiguration({ ...stack, environment: {} });
    return stack;
  },
  structureInputs: () => ({}),
  create(stack, context) {
    return { name: "external-compose", async resolve({ signal }) {
      const listed = await executeComposeCommand("docker", [...composeCommand(stack), "ps", "--status", "running", "--services"],
        { cwd: dirname(context.configPath), env: { ...process.env, ...context.env }, signal });
      const running = new Set(listed.trim().split(/\s+/));
      for (const service of stack.services) if (!running.has(service)) throw new Error(`Compose project ${stack.project} has no running service ${service}`);
      return serviceBinding({ stack });
    } };
  }
});
