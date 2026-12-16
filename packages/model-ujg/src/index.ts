import { compileEdJourneyPlan, resolveEdJourneyPath, type CompileUjgJourneyPlanOptions } from "./compile.js";
import type { UjgDocument, UjgInput, ResolvedUjgDocumentGraph } from "./document.js";
import { unsupported } from "./errors.js";
import { documentLocation, readDocument, loadUjgDocumentGraph, assertResolvedGraph } from "./imports.js";
import { toEdJourneyMap } from "./projections/journey-map.js";
import { readUjgText } from "./text.js";
import { buildUjgModel } from "./versions/ed/build.js";
import { validateEdGraph } from "./versions/ed/validation.js";
import { parseEdDocument, specVersion } from "./versions/ed/vocabulary.js";

export type { UjgNode, UjgDocument, UjgInput, UjgJsonDocument, ResolvedUjgDocumentGraph } from "./document.js";
export type { CompileUjgJourneyPlanOptions } from "./compile.js";
export type { ConditionAssumptions, StepConditionAssumption } from "./planner/conditions.js";
export { UjgCompileError } from "./errors.js";
export { loadUjgDocumentGraph } from "./imports.js";
export type { JourneyMapDocument } from "./projections/journey-map.js";

/** Parse a single YAML-LD or JSON-LD document; reference validation requires its import closure. */
export function parseUjgDocument(source: string): UjgDocument {
  return parseEdDocument(readUjgText(source));
}

/** Retrieve one document. Use loadUjgDocumentGraph to resolve its imports. */
export async function loadUjgDocument(input: URL | string): Promise<UjgDocument> {
  return (await readDocument(documentLocation(input))).document;
}

export async function compileUjgJourneyPlan(input: UjgInput, options: CompileUjgJourneyPlanOptions = {}) {
  return compileEdJourneyPlan(await loadUjgDocumentGraph(input, options), options);
}

export async function resolveUjgJourneyPath(input: UjgInput, options: CompileUjgJourneyPlanOptions = {}) {
  return resolveEdJourneyPath(await loadUjgDocumentGraph(input, options), options);
}

/** Project the same validated import snapshot that supplies compilation. */
export function toJourneyMapDocument(input: UjgDocument | ResolvedUjgDocumentGraph) {
  if ("kind" in input && input.kind === "resolved-ujg-document-graph") {
    assertResolvedGraph(input);
    return view(input);
  }
  const document = parseEdDocument(input);
  if (document.imports?.length) unsupported("Map projection of imports requires loadUjgDocumentGraph first");
  return view({ kind: "resolved-ujg-document-graph", specVersion, root: document, documents: [{ document }], nodes: document.nodes ?? [], nodeSources: {} });
}

function view(graph: ResolvedUjgDocumentGraph) {
  validateEdGraph(graph);
  return toEdJourneyMap(buildUjgModel(graph));
}

export type { RepresentationInput } from "./representation.js";
export type { ConcreteStructure } from "./graph/concrete.js";
export type { ConcreteMember, ConcreteScope } from "./graph/position.js";
export type { Recognition } from "./modules/observability.js";
