import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stringify } from "yaml";
import { defineModelPlugin, knownOptions, optionalString, optionsObject, requiredString } from "@openuji/journey-plugin";
import { compileUjgJourneyPlan, declareDiscoveredMaterializations, loadUjgDocumentGraph } from "./index.js";
import { toJourneyMapDocument } from "./journey-map.js";
import { readUjgText } from "./text.js";

/** The rewritten document in its source's format: JSON-LD stays JSON, YAML-LD stays YAML (comments are not kept). */
const serializeLike = (source: string, document: unknown) =>
  /^\s*[[{]/.test(source) ? `${JSON.stringify(document, null, 2)}\n` : stringify(document, { lineWidth: 0 });

type ExecutionChoice = Readonly<{ step: string; edge: string; journey?: string }>;

/**
 * Model options. `executionChoices` (editor's-draft documents only) resolve a branch or a scheduling conflict while a
 * Scenario Step is walked: each names the Step IRI, the Graph edge and, where needed, the edge's source Journey.
 */
type ModelSettings = Readonly<{ executionChoices: readonly ExecutionChoice[] }>;

/** Absent settings, when a host creates the model without parsing options, mean no choices. */
function parseModelOptions(options: Record<string, unknown>): ModelSettings | undefined {
  knownOptions(options, ["executionChoices"]);
  if (options.executionChoices === undefined) return { executionChoices: [] };
  if (!Array.isArray(options.executionChoices)) throw new Error("executionChoices must be an array");
  return {
    executionChoices: options.executionChoices.map((value, index) => {
      const item = optionsObject(value, `executionChoices[${index}]`);
      knownOptions(item, ["step", "edge", "journey"]);
      const journey = optionalString(item.journey, `executionChoices[${index}].journey`);
      return { step: requiredString(item.step, `executionChoices[${index}].step`), edge: requiredString(item.edge, `executionChoices[${index}].edge`), ...(journey ? { journey } : {}) };
    })
  };
}

export const journeyMeshPlugin = defineModelPlugin({
  kind: "model",
  parse: parseModelOptions,
  create(settings) {
    const executionChoices = settings?.executionChoices ?? [];
    // One preparation snapshot: compile and view must not independently refetch imports.
    const graphs = new Map<string, ReturnType<typeof loadUjgDocumentGraph>>();
    const graphFor = (source: string) => {
      let graph = graphs.get(source);
      if (!graph) { graph = loadUjgDocumentGraph(source); graphs.set(source, graph); }
      return graph;
    };
    return {
      compile: async (source, journeyId) => compileUjgJourneyPlan(await graphFor(source), { journeyId, ...(executionChoices.length ? { executionChoices } : {}) }),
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
