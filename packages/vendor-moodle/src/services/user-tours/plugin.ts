import { readFile } from "node:fs/promises";
import { booleanOption, defineServicePlugin, knownOptions, requiredString, stringArray } from "@journey-mesh/plugin";
import { composeStackContract } from "@journey-mesh/service-docker/compose";
import { userToursService } from "./user-tours.js";

/** Imports user tour exports into the Moodle site of a `stack` input (`./stack/service`). */
export const journeyMeshPlugin = defineServicePlugin({
  kind: "service", inputs: { stack: composeStackContract },
  parse(options, context) {
    knownOptions(options, ["directory", "service", "tours", "disableOthers"]);
    const tours = stringArray(options.tours, "tours").map((path) => context.resolvePath(path));
    if (!tours.length) throw new Error("tours must list at least one tour export");
    return {
      directory: context.resolvePath(requiredString(options.directory, "directory")),
      service: requiredString(options.service ?? "moodle", "service"),
      tours, disableOthers: booleanOption(options.disableOthers, true)
    };
  },
  structureInputs: async ({ tours, disableOthers }) => ({ tours: await Promise.all(tours.map((path) => readFile(path, "utf8"))), disableOthers }),
  create(settings, _context, { inputs }) { return userToursService(settings, undefined, inputs); }
});
