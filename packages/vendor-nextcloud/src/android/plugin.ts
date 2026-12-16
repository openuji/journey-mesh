import { androidClientContract } from "@journey-mesh/platform-android";
import { contextSteps, defineClientPlugin, knownOptions, optionsObject, requiredString } from "@journey-mesh/plugin";
import { structuralNativeEntries } from "../shared/resolver.js";
import { nextcloudAndroidClient, type NextcloudAndroidEntry } from "./client.js";
import { parseClientBindings, validateConfiguredOperations } from "@journey-mesh/plugin/client";

function entries(options: Record<string, unknown>): Record<string, NextcloudAndroidEntry> {
  return Object.fromEntries(Object.entries(optionsObject(options.entries, "entries")).map(([id, raw]) => {
    if (raw === "application") return [id, "application"];
    const item = optionsObject(raw, `entry ${id}`);
    if (item.kind !== "deep-link") throw new Error(`Android entry ${id} must be application or deep-link`);
    return [id, { kind: "deep-link", route: requiredString(item.route, `entry ${id}.route`) }];
  }));
}

export const journeyMeshPlugin = defineClientPlugin({
  kind: "client", clientContract: androidClientContract,
  parse(options, context) {
    knownOptions(options, ["touchpoints", "users", "entries", "transitionValues"]);
    validateConfiguredOperations(options, contextSteps(context));
    const settings = { ...parseClientBindings(options), entries: entries(options) };
    nextcloudAndroidClient(settings);
    return settings;
  },
  structureInputs: ({ entries }) => ({ entries: structuralNativeEntries(entries) }),
  create(settings) { return nextcloudAndroidClient(settings); }
});
