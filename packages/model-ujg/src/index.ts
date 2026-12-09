import { unsupported, type UjgDocument, type UjgInput, type ResolvedUjgDocumentGraph, type CompileUjgJourneyPlanOptions } from "./document.js";
import { compileEdJourneyPlan } from "./compile.js";
import { documentLocation, readDocument, loadUjgDocumentGraph, assertResolvedGraph } from "./imports.js";
import { buildUjgModel } from "./model/build.js";
import { toEdJourneyMap } from "./projections/journey-map.js";
import { readUjgText } from "./text.js";
import { validateEdGraph } from "./versions/ed/validation.js";
import { parseEdDocument, specVersion } from "./versions/ed/vocabulary.js";

export type { UjgNode, UjgDocument, UjgInput, ResolvedUjgDocumentGraph, CompileUjgJourneyPlanOptions } from "./document.js";
export type { ConditionAssumptions, StepConditionAssumption } from "./planner/conditions.js";
export { UjgCompileError } from "./document.js";
export { loadUjgDocumentGraph } from "./imports.js";
export { declareEdMaterializations as declareDiscoveredMaterializations } from "./versions/ed/materializations.js";
export type { UjgJsonDocument } from "./document.js";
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
