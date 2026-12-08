import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stringify } from "yaml";
import { defineModelPlugin, knownOptions, optionalString, optionsObject, type ModelCompileRequest } from "@openuji/journey-plugin";
import { snapshot, unsupported } from "./document.js";
import { ujgModelExtension, type UjgModelExtension } from "./extension.js";
import { compileUjgJourneyPlan, declareDiscoveredMaterializations, loadUjgDocumentGraph, toJourneyMapDocument } from "./index.js";
import type { Id } from "./model/model.js";
import type { CheckProvider } from "./planner/checks.js";
import { isAbsoluteIri, mergeConditionAssumptions, type ConditionAssumptions } from "./planner/conditions.js";
import type { Resolver } from "./planner/resolver.js";
import { readUjgText } from "./text.js";

type ConditionAssumptionEntry = Readonly<{
  test?: string;
  segment?: string;
  select?: Id;
  stepPath?: readonly Id[];
  conditions: Readonly<Record<Id, boolean>>;
}>;

type ModelSettings = Readonly<{
  conditionAssumptions: readonly ConditionAssumptionEntry[];
}>;

const modelOptionKeys = Object.keys({ conditionAssumptions: true } satisfies Record<keyof ModelSettings, true>);
const assumptionEntryKeys = Object.keys({
  test: true, segment: true, select: true, stepPath: true, conditions: true
} satisfies Record<keyof ConditionAssumptionEntry, true>);
const compareCodeUnit = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

/** The rewritten document in its source's format: JSON-LD stays JSON, YAML-LD stays YAML (comments are not kept). */
const serializeLike = (source: string, document: unknown) =>
  /^\s*[[{]/.test(source) ? `${JSON.stringify(document, null, 2)}\n` : stringify(document, { lineWidth: 0 });

function parseStepPathOption(raw: unknown, label: string): readonly Id[] {
  if (!Array.isArray(raw) || !raw.length) throw new Error(`${label} must be a nonempty array of absolute Step IRIs`);
  for (const item of raw) {
    if (!isAbsoluteIri(item)) throw new Error(`${label}: Step ${JSON.stringify(item)} must be an absolute IRI`);
  }
  return raw as readonly Id[];
}

function parseConditionsOption(raw: unknown, label: string): Readonly<Record<Id, boolean>> {
  const object = optionsObject(raw, label);
  const keys = Object.keys(object);
  if (!keys.length) throw new Error(`${label} must not be empty`);
  const entries: Array<readonly [Id, boolean]> = [];
  for (const key of keys) {
    if (!isAbsoluteIri(key)) throw new Error(`${label}: Condition ${JSON.stringify(key)} must be an absolute IRI`);
    const value = object[key];
    if (typeof value !== "boolean") throw new Error(`${label}.${key} must be a strict boolean`);
    entries.push([key, value]);
  }
  return Object.fromEntries(entries.sort(([left], [right]) => compareCodeUnit(left, right)));
}

function parseAssumptionEntry(raw: unknown, index: number): ConditionAssumptionEntry {
  const label = `conditionAssumptions[${index}]`;
  const entry = optionsObject(raw, label);
  knownOptions(entry, assumptionEntryKeys);
  const test = optionalString(entry.test, `${label}.test`);
  const segment = optionalString(entry.segment, `${label}.segment`);
  const select = optionalString(entry.select, `${label}.select`);
  if (test === undefined && select === undefined) throw new Error(`${label} must specify at least test or select`);
  if (segment !== undefined && test === undefined) throw new Error(`${label}.segment requires ${label}.test`);
  if (select !== undefined && !isAbsoluteIri(select)) throw new Error(`${label}.select must be an absolute IRI`);
  const stepPath = entry.stepPath === undefined ? undefined : parseStepPathOption(entry.stepPath, `${label}.stepPath`);
  const conditions = parseConditionsOption(entry.conditions, `${label}.conditions`);
  return {
    ...(test === undefined ? {} : { test }),
    ...(segment === undefined ? {} : { segment }),
    ...(select === undefined ? {} : { select }),
    ...(stepPath === undefined ? {} : { stepPath }),
    conditions
  };
}

/**
 * Only Scenario-scoped Condition assumptions are configurable on the model; Graph traversal controls remain forbidden (D15).
 */
function parseModelOptions(options: Record<string, unknown>): ModelSettings | undefined {
  knownOptions(options, modelOptionKeys);
  if (options.conditionAssumptions === undefined) return undefined;
  if (!Array.isArray(options.conditionAssumptions)) throw new Error("conditionAssumptions must be an array");
  return snapshot({
    conditionAssumptions: options.conditionAssumptions.map((entry, index) => parseAssumptionEntry(entry, index))
  });
}

function matchesEntry(entry: ConditionAssumptionEntry, journeyId: string, request?: ModelCompileRequest): boolean {
  if (entry.test !== undefined && entry.test !== request?.testId) return false;
  if (entry.segment !== undefined && entry.segment !== request?.segment) return false;
  if (entry.select !== undefined && entry.select !== journeyId) return false;
  return true;
}

function matchedAssumptions(settings: ModelSettings | undefined, journeyId: string, request?: ModelCompileRequest): ConditionAssumptions | undefined {
  const matched = (settings?.conditionAssumptions ?? []).filter((entry) => matchesEntry(entry, journeyId, request));
  if (!matched.length) return undefined;
  if (request?.resolver !== undefined && request.resolver.use !== "scenario") {
    unsupported(`Condition assumptions matched journey item ${request.segment ?? journeyId} using non-Scenario resolver ${request.resolver.use}; scope assumptions to Scenario items only`);
  }
  return mergeConditionAssumptions(matched);
}

/** The extensions' resolvers, by `<extension id>/<name>`. */
const extensionResolvers = (extensions: Readonly<Record<string, UjgModelExtension>>): Readonly<Record<string, Resolver>> =>
  Object.fromEntries(Object.entries(extensions).flatMap(([id, extension]) => Object.entries(extension.resolvers ?? {}).map(([name, resolver]) => [`${id}/${name}`, resolver])));

/** The extensions' check providers, by `<extension id>/<name>`. */
const extensionChecks = (extensions: Readonly<Record<string, UjgModelExtension>>): Readonly<Record<string, CheckProvider>> =>
  Object.fromEntries(Object.entries(extensions).flatMap(([id, extension]) => Object.entries(extension.checks ?? {}).map(([name, provider]) => [`${id}/${name}`, provider])));

export const journeyMeshPlugin = defineModelPlugin<ModelSettings | undefined, UjgModelExtension>({
  kind: "model",
  extensionContract: ujgModelExtension,
  parse: parseModelOptions,
  create(settings, _context, { extensions }) {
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
      compile: async (source, journeyId, request) => {
        const conditionAssumptions = matchedAssumptions(settings, journeyId, request);
        return compileUjgJourneyPlan(await graphFor(source), {
          journeyId, resolvers, checkProviders,
          ...(request?.resolver ? { resolver: request.resolver } : {}),
          ...(request?.checks?.length ? { checks: request.checks } : {}),
          ...(conditionAssumptions ? { conditionAssumptions } : {})
        });
      },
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
