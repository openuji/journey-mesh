import { webClientContract } from "@journey-mesh/platform-web";
import { contextSteps, defineClientPlugin, knownOptions, optionsObject, requiredString } from "@journey-mesh/plugin";
import { parseClientBindings, validateConfiguredOperations } from "@journey-mesh/plugin/client";
import { structuralRoute } from "../shared/resolver.js";
import { nextcloudWebClient } from "./client.js";

export const journeyMeshPlugin = defineClientPlugin({
  kind: "client", clientContract: webClientContract,
  parse(options, context) {
    knownOptions(options, ["touchpoints", "users", "entries", "transitionValues"]);
    const entries = Object.fromEntries(Object.entries(optionsObject(options.entries, "entries")).map(([id, value]) => [id, requiredString(value, "web entry route")]));
    validateConfiguredOperations(options, contextSteps(context));
    const settings = { ...parseClientBindings(options), entries };
    nextcloudWebClient(settings);
    return settings;
  },
  structureInputs: ({ entries }) => ({
    entries: Object.fromEntries(Object.entries(entries).map(([id, route]) => [id, structuralRoute(route)]))
  }),
  create(settings) { return nextcloudWebClient(settings); }
});
