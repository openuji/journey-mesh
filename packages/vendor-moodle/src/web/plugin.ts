import { webClientContract } from "@journey-mesh/platform-web";
import { contextSteps, defineClientPlugin, knownOptions, optionsObject, requiredString } from "@journey-mesh/plugin";
import { parseClientBindings, validateConfiguredOperations } from "@journey-mesh/plugin/client";
import { moodleWebClient } from "./client.js";

export const journeyMeshPlugin = defineClientPlugin({
  kind: "client", clientContract: webClientContract,
  parse(options, context) {
    knownOptions(options, ["touchpoints", "users", "entries", "transitionValues"]);
    const entries = Object.fromEntries(Object.entries(optionsObject(options.entries, "entries")).map(([id, value]) => [id, requiredString(value, `entries.${id}`)]));
    validateConfiguredOperations(options, contextSteps(context));
    const settings = { ...parseClientBindings(options), entries };
    moodleWebClient(settings);
    return settings;
  },
  structureInputs: ({ entries }) => ({ entries }),
  create(settings) { return moodleWebClient(settings); }
});
