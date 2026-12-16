import { stringify } from "yaml";
import { defineModelPlugin, knownOptions, optionalString, optionsObject, type MaterialisedMovement, type ModelCompileRequest, type MovementCompletion } from "@journey-mesh/plugin";
import { digestOf } from "@journey-mesh/plugin/node";
import { integrate, type ReadingOrder } from "./acquisition.js";
import { compileEdJourneyPlan, compilerId, completeEdJourneyPlan, refuseFrontier, resolveEdAcquisition, resolveEdJourneyPath, type CompileUjgJourneyPlanOptions, type ResolvedEdPath } from "./compile.js";
import type { ResolvedUjgDocumentGraph } from "./document.js";
import { snapshot, unsupported } from "./errors.js";
import { ujgModelExtension, type UjgModelExtension } from "./extension.js";
import { extendUjgDocumentGraph } from "./imports.js";
import { loadUjgDocumentGraph, parseUjgDocument, toJourneyMapDocument } from "./index.js";
import { completeMovement } from "./lowering/lower.js";
import type { Id } from "./modules/core.js";
import type { CheckProvider } from "./planner/checks.js";
import type { Resolved } from "./planner/history.js";
import { isAbsoluteIri, mergeConditionAssumptions, parseConditionMap, parseStepPath, type ConditionAssumptions } from "./planner/conditions.js";
import type { ConcreteFrontier, ModelResolver } from "./planner/resolver.js";
import type { RepresentationInput } from "./representation.js";
import { buildUjgModel } from "./versions/ed/build.js";
import { materialisationDocument, materialisationsFor, refuseDeclaredMaterializations } from "./versions/ed/generated.js";
import { parseEdDocument } from "./versions/ed/vocabulary.js";

type ConditionAssumptionEntry = Readonly<{
  test?: string;
  segment?: string;
  select?: Id;
  stepPath?: readonly Id[];
  conditions: Readonly<Record<Id, boolean>>;
}>;

type ModelSettings = Readonly<{
  conditionAssumptions: readonly ConditionAssumptionEntry[];
  /** The AdjacentTransitions that are the order in which a page shows the members of a collection. */
  readingOrder: ReadingOrder;
}>;

const modelOptionKeys = Object.keys({ conditionAssumptions: true, readingOrder: true } satisfies Record<keyof ModelSettings, true>);
const assumptionEntryKeys = Object.keys({
  test: true, segment: true, select: true, stepPath: true, conditions: true
} satisfies Record<keyof ConditionAssumptionEntry, true>);
/** Option errors are configuration errors, not compile errors. */
const optionError = (message: string): never => { throw new Error(message); };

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
  const stepPath = entry.stepPath === undefined ? undefined : parseStepPath(entry.stepPath, `${label}.stepPath`, optionError);
  const conditions = parseConditionMap(entry.conditions, `${label}.conditions`, optionError);
  return {
    ...(test === undefined ? {} : { test }),
    ...(segment === undefined ? {} : { segment }),
    ...(select === undefined ? {} : { select }),
    ...(stepPath === undefined ? {} : { stepPath }),
    conditions
  };
}

function parseReadingOrder(raw: unknown): ReadingOrder {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.some((id) => typeof id !== "string" || !isAbsoluteIri(id))) throw new Error("readingOrder must be an array of absolute IRIs");
  return raw;
}

/**
 * Only Scenario-scoped Condition assumptions are configurable on the model; Graph traversal controls remain forbidden.
 * What a page shows is read as the order of the members of a collection only where `readingOrder` says so.
 */
function parseModelOptions(options: Record<string, unknown>): ModelSettings | undefined {
  knownOptions(options, modelOptionKeys);
  if (options.conditionAssumptions === undefined && options.readingOrder === undefined) return undefined;
  if (options.conditionAssumptions !== undefined && !Array.isArray(options.conditionAssumptions)) throw new Error("conditionAssumptions must be an array");
  return snapshot({
    conditionAssumptions: (options.conditionAssumptions ?? []).map((entry: unknown, index: number) => parseAssumptionEntry(entry, index)),
    readingOrder: parseReadingOrder(options.readingOrder)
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
const extensionResolvers = (extensions: Readonly<Record<string, UjgModelExtension>>): Readonly<Record<string, ModelResolver>> =>
  Object.fromEntries(Object.entries(extensions).flatMap(([id, extension]) => Object.entries(extension.resolvers ?? {}).map(([name, resolver]) => [`${id}/${name}`, resolver])));

/** The extensions' check providers, by `<extension id>/<name>`. */
const extensionChecks = (extensions: Readonly<Record<string, UjgModelExtension>>): Readonly<Record<string, CheckProvider>> =>
  Object.fromEntries(Object.entries(extensions).flatMap(([id, extension]) => Object.entries(extension.checks ?? {}).map(([name, provider]) => [`${id}/${name}`, provider])));

/** A graph that declares no materializations of its own, so that a generated document can. */
function materialisable(graph: ResolvedUjgDocumentGraph): ResolvedUjgDocumentGraph {
  refuseDeclaredMaterializations(graph);
  return graph;
}

/** The transitions a journey takes with user interaction, which generated ways are for. */
const transitionsTaken = ({ steps }: ResolvedEdPath): ReadonlySet<string> =>
  new Set(steps.flatMap((step) => step.kind === "required-movement" ? [step.transition.id] : []));

/** Complete a movement with derived ways, or delegate single-modality producer text entry validation to `completeMovement`. */
function completeMovementItem(graph: ResolvedUjgDocumentGraph, item: MovementCompletion) {
  const effective = "ways" in item
    ? extendUjgDocumentGraph(graph, parseEdDocument(materialisationDocument("movement", [{ graph, movement: item.movement, ways: item.ways }])))
    : graph;
  return snapshot(completeMovement(buildUjgModel(effective), item.movement, "ways" in item ? undefined : item.producerModalityId));
}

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
    const pathOptions = (journeyId: string, request?: ModelCompileRequest): CompileUjgJourneyPlanOptions => {
      const conditionAssumptions = matchedAssumptions(settings, journeyId, request);
      return {
        journeyId, resolvers, checkProviders,
        ...(request?.representation === undefined ? {} : { representation: request.representation as RepresentationInput }),
        ...(request?.resolver ? { resolver: request.resolver } : {}),
        ...(request?.checks?.length ? { checks: request.checks } : {}),
        ...(conditionAssumptions ? { conditionAssumptions } : {})
      };
    };
    const derived = async ({ source, ...item }: MaterialisedMovement) => ({ ...item, graph: await graphFor(source) });
    return {
      compile: async (source, journeyId, request) => {
        const graph = materialisable(await graphFor(source));
        const { materialisation, ways } = request ?? {};
        const options = pathOptions(journeyId, request);
        if (materialisation === undefined) return compileEdJourneyPlan(graph, options);
        // The path is resolved once: what the document declares is about the movements it takes, and completes them.
        const path = resolveEdJourneyPath(graph, options);
        return completeEdJourneyPlan(extendUjgDocumentGraph(graph, materialisationsFor(transitionsTaken(path), ways, parseUjgDocument(materialisation))), path, options);
      },
      materialisation: {
        version: compilerId,
        resolvePath: async (source, journeyId, request, previous) => {
          const { history, frontier, acquisition, stoppedAt: _stoppedAt, ...path } = resolveEdAcquisition(materialisable(await graphFor(source)), {
            ...pathOptions(journeyId, request), ...(previous === undefined ? {} : { previous: previous as Resolved })
          });
          if (frontier && !acquisition) return refuseFrontier(frontier);
          return { ...path, ...(frontier ? { history: { history, frontier }, frontier: acquisition } : {}) };
        },
        integrate: async (source, { identity }, recognized, representation) =>
          integrate(buildUjgModel(await graphFor(source)), identity as ConcreteFrontier, recognized, representation as RepresentationInput | undefined, settings?.readingOrder),
        complete: async (item) => completeMovementItem(materialisable(await graphFor(item.source)), item),
        write: async (testId, items) => stringify(materialisationDocument(testId, await Promise.all(items.map(derived))), { lineWidth: 0 }),
        digest: async (source) => digestOf((await graphFor(source)).nodes)
      },
      resolveOperation(plan, selector) {
        const matches = plan.operations.filter((operation) => (operation.kind === "state" ? operation.state.id : operation.transition.id) === selector);
        if (matches.length !== 1) throw new Error(`Unknown or ambiguous UJG operation selector: ${selector}`);
        return matches[0];
      },
      /** The journey map is projected from the same UJG document that is executed. */
      async view(source) {
        return { format: "journey-map", document: toJourneyMapDocument(await graphFor(source)) };
      }
    };
  }
});
