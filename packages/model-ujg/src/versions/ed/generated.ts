// Writes derived materialisations as a document of their own, and reads the part of one that concerns a document graph.
// Every generated IRI is made from the content it names, so the same derivation always gives the same document, and
// a way derived twice is declared once.
import { canonicalJson } from "@journey-mesh/core";
import type { DerivedLocator, DerivedMaterialisation, DerivedWays, RequiredMovement } from "@journey-mesh/plugin";
import { digestOf } from "@journey-mesh/plugin/node";

import type { ResolvedUjgDocumentGraph, UjgDocument, UjgJsonDocument, UjgNode } from "../../document.js";
import { unsupported } from "../../errors.js";
import { edGraph, has, refs } from "./graph.js";
import { documentIri, stepNode } from "./materializations.js";
import { contextRoot, type EdModule } from "./terms.js";

type Json = Record<string, unknown>;
type MaterializationType = "TransitionMaterialization" | "FallbackTransitionMaterialization";
/** What a graph's movement is performed by. */
export type DerivedMovement = Readonly<{ graph: ResolvedUjgDocumentGraph; movement: RequiredMovement; ways: DerivedWays }>;

const contexts: readonly EdModule[] = ["core", "graph", "l10n", "observability", "operability"];
const keys = { id: "id", type: "type" } as const;
const iri = (kind: string, content: unknown) => `urn:journey-mesh:${kind}:${digestOf(content).slice(0, 16)}`;

const isMaterialization = (item: UjgNode) => has(item, "TransitionMaterialization") || has(item, "FallbackTransitionMaterialization");

/** A materialised test performs only what was generated for it, so its authored documents must not declare anything else. */
export function refuseDeclaredMaterializations({ nodes, nodeSources }: ResolvedUjgDocumentGraph): void {
  const declared = nodes.filter(isMaterialization).map((item) => item["@id"]);
  if (declared.length) unsupported(`${nodeSources[declared[0]!]!.join(", ")} declares ${declared.join(", ")}; a test with a materialisation performs only the generated document, so remove them`);
}

/** The part of a generated document about the transitions of `graph`. */
export function materialisationsFor(graph: ResolvedUjgDocumentGraph, document: UjgDocument): UjgDocument {
  const known = new Set(graph.nodes.map((item) => item["@id"]));
  const nodes = document.nodes ?? [];
  const foreign = new Set(nodes.filter((item) => isMaterialization(item) && !known.has(item.materializationTransition as string))
    .flatMap((item) => [item["@id"], ...refs(item.materializationSteps)]));
  return { ...document, nodes: nodes.filter((item) => !foreign.has(item["@id"])) };
}

export function materialisationDocument(testId: string, derived: readonly DerivedMovement[]): UjgJsonDocument {
  const nodes = new Map<string, Json>();
  const intended = new Map<string, Readonly<{ id: string; at: string }>>();
  for (const { graph, movement, ways } of derived) {
    const context = movementContext(graph, movement);
    const id = declare(nodes, "TransitionMaterialization", context, ways.canonical);
    const at = movement.operation.id;
    const key = canonicalJson([context, ways.canonical.modalityId]);
    const other = intended.get(key);
    if (other && other.id !== id) {
      unsupported(`${movement.operation.transition.id} is performed through ${ways.canonical.modalityId} with different steps at ${other.at} and at ${at}, and the model can declare only one intended way`);
    }
    if (!other) intended.set(key, { id, at });
    for (const fallback of ways.fallbacks) declare(nodes, "FallbackTransitionMaterialization", context, fallback);
  }
  return {
    "@context": contexts.map((module) => `${contextRoot}${module}.context.jsonld`),
    id: `urn:journey-mesh:materialisations:${encodeURIComponent(testId)}`, type: "UJGDocument", nodes: [...nodes.values()]
  };
}

/** What tells one materialization of a transition from another. The source State counts only where several offer the transition. */
function movementContext(graph: ResolvedUjgDocumentGraph, { operation, direction, sourceStates }: RequiredMovement): Json {
  const offering = edGraph(graph).offering.get(operation.transition.id) ?? [];
  const source = offering.length > 1 ? offering.find((state) => sourceStates.includes(state)) : undefined;
  return {
    materializationTransition: operation.transition.id,
    ...(direction ? { materializationDirection: documentIri(`operability:${direction}`) } : {}),
    ...(source ? { materializationSourceState: source } : {})
  };
}

function declare(nodes: Map<string, Json>, type: MaterializationType, context: Json, { label, modalityId, start, steps }: DerivedMaterialisation): string {
  const id = iri("materialisation", { type, context, label, modalityId, start, steps });
  const stepIds = steps.map((_step, index) => `${id}:step:${index + 1}`);
  steps.forEach(({ locator, ...step }, index) =>
    add(nodes, stepNode(keys, { ...step, ...(locator ? { locatorId: locatorFor(nodes, locator) } : {}) }, stepIds[index]!, stepIds[index - 1])));
  return add(nodes, {
    id, type, label, ...context, materializationModality: documentIri(modalityId),
    ...(start ? { materializationStartLocator: locatorFor(nodes, start) } : {}), materializationSteps: stepIds
  });
}

function add(nodes: Map<string, Json>, node: Json & { id?: unknown }): string {
  nodes.set(node.id as string, node);
  return node.id as string;
}

/** The IRI of a locator, which is declared here unless the authored model declares it. */
function locatorFor(nodes: Map<string, Json>, locator: DerivedLocator): string {
  if ("declared" in locator) return locator.declared;
  const { role, accessibleName, features } = locator;
  // The name was read from the page, so its language is not known.
  const locale = add(nodes, { id: "urn:journey-mesh:locale:undetermined", type: "Locale", localeCode: "und" });
  const name = add(nodes, { id: iri("message", accessibleName), type: "MessageMeta", defaultLocale: locale });
  add(nodes, { id: `${name}:value`, type: "Message", messageMeta: name, locale, messageValue: accessibleName });
  const accessibleFeatures = Object.entries(features).map(([featureName, value]) =>
    add(nodes, { id: iri("feature", [featureName, value]), type: "AccessibleFeature", accessibleFeatureName: featureName, accessibleFeatureValue: value }));
  return add(nodes, { id: iri("locator", locator), type: "AccessibleLocator", role, accessibleName: name, ...(accessibleFeatures.length ? { accessibleFeatures } : {}) });
}
