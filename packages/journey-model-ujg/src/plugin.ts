import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stringify } from "yaml";
import { defineModelPlugin, knownOptions } from "@openuji/journey-plugin";
import { ujgModelExtension, type UjgModelExtension } from "./extension.js";
import { compileUjgJourneyPlan, declareDiscoveredMaterializations, loadUjgDocumentGraph, toJourneyMapDocument } from "./index.js";
import type { CheckProvider } from "./planner/checks.js";
import type { Resolver } from "./planner/resolver.js";
import { readUjgText } from "./text.js";

/** The rewritten document in its source's format: JSON-LD stays JSON, YAML-LD stays YAML (comments are not kept). */
const serializeLike = (source: string, document: unknown) =>
  /^\s*[[{]/.test(source) ? `${JSON.stringify(document, null, 2)}\n` : stringify(document, { lineWidth: 0 });

/** The model takes no options: Graph traversal is not configurable (D15); a journey item selects a resolver instead. */
function parseModelOptions(options: Record<string, unknown>): undefined {
  knownOptions(options, []);
  return undefined;
}

/** The extensions' resolvers, by `<extension id>/<name>`. */
const extensionResolvers = (extensions: Readonly<Record<string, UjgModelExtension>>): Readonly<Record<string, Resolver>> =>
  Object.fromEntries(Object.entries(extensions).flatMap(([id, extension]) => Object.entries(extension.resolvers ?? {}).map(([name, resolver]) => [`${id}/${name}`, resolver])));

/** The extensions' check providers, by `<extension id>/<name>`. */
const extensionChecks = (extensions: Readonly<Record<string, UjgModelExtension>>): Readonly<Record<string, CheckProvider>> =>
  Object.fromEntries(Object.entries(extensions).flatMap(([id, extension]) => Object.entries(extension.checks ?? {}).map(([name, provider]) => [`${id}/${name}`, provider])));

export const journeyMeshPlugin = defineModelPlugin({
  kind: "model",
  extensionContract: ujgModelExtension,
  parse: parseModelOptions,
  create(_settings, _context, { extensions }) {
    const resolvers = extensionResolvers(extensions);
    const checkProviders = extensionChecks(extensions);
    // One preparation snapshot: compile and view must not independently refetch imports.
    const graphs = new Map<string, ReturnType<typeof loadUjgDocumentGraph>>();
    const graphFor = (source: string) => {
      let graph = graphs.get(source);
      if (!graph) { graph = loadUjgDocumentGraph(source); graphs.set(source, graph); }
      return graph;
    };
    return {
      compile: async (source, journeyId, request) => compileUjgJourneyPlan(await graphFor(source), {
        journeyId, resolvers, checkProviders,
        ...(request?.resolver ? { resolver: request.resolver } : {}),
        ...(request?.checks?.length ? { checks: request.checks } : {})
      }),
      resolveOperation(plan, selector) {
        const matches = plan.operations.filter((operation) => (operation.kind === "state" ? operation.state.id : operation.transition.id) === selector);
        if (matches.length !== 1) throw new Error(`Unknown or ambiguous UJG operation selector: ${selector}`);
        return matches[0];
      },
      /** The journey map is projected from the same JSON-LD document that is executed. */
      async view(source) {
        return { format: "journey-map", document: toJourneyMapDocument(await graphFor(source)) };
      },
      /** Rewrites a local document only; the caller writes the returned text. */
      async declareMaterializations(source, found) {
        const path = source.startsWith("file:") ? fileURLToPath(source) : URL.canParse(source) ? undefined : source;
        if (!path) throw new Error(`Discovered steps can be declared only in a local UJG document, not ${source}`);
        const text = await readFile(path, "utf8");
        const result = declareDiscoveredMaterializations(readUjgText(text, pathToFileURL(path)), found);
        const changed = result.writes.some((write) => write.outcome !== "kept");
        return { ...(changed ? { document: serializeLike(text, result.document) } : {}), writes: result.writes };
      }
    };
  }
});
