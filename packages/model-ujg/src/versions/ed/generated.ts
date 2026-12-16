// Writes derived materialisations as a document of their own, and reads the part of one that concerns a journey.
// Every generated IRI is made from the content it names, so the same derivation always gives the same document, and
// a way derived twice is declared once.
import { canonicalJson } from "@journey-mesh/core";
import type { ResolvedAccessibleLocator, ResolvedEndpoint } from "@journey-mesh/execution-model";
import type { DerivedLocator, DerivedMaterialisation, DerivedStep, DerivedWays, RequiredMovement } from "@journey-mesh/plugin";
import { digestOf } from "@journey-mesh/plugin/node";

import type { ResolvedUjgDocumentGraph, UjgDocument, UjgJsonDocument, UjgNode } from "../../document.js";
import { invalid, unsupported } from "../../errors.js";
import { scopedLocatorExtension, scopedLocatorIri, type ScopedLocator } from "../../modules/observability.js";
import { edGraph, has, refs } from "./graph.js";
import { contextRoot, type EdModule } from "./terms.js";

type Json = Record<string, unknown>;
type MaterializationType = "TransitionMaterialization" | "FallbackTransitionMaterialization";
/** What a graph's movement is performed by. */
export type DerivedMovement = Readonly<{ graph: ResolvedUjgDocumentGraph; movement: RequiredMovement; ways: DerivedWays }>;

const contexts: readonly EdModule[] = ["core", "graph", "l10n", "observability", "operability"];
const iri = (kind: string, content: unknown) => `urn:journey-mesh:${kind}:${digestOf(content).slice(0, 16)}`;
/** Standard modalities and move kinds as the ED contexts spell them: `observability:keyboard` is `ujgobservability:keyboard`. */
const documentIri = (id: string) => /^(observability|operability):/.test(id) ? `ujg${id}` : id;

const isMaterialization = (item: UjgNode) => has(item, "TransitionMaterialization") || has(item, "FallbackTransitionMaterialization");

/** Authored model documents must not declare materializations; Journey Mesh performs only generated materialisations. */
export function refuseDeclaredMaterializations({ nodes, nodeSources }: ResolvedUjgDocumentGraph): void {
  const declared = nodes.filter(isMaterialization).map((item) => item["@id"]);
  if (declared.length) unsupported(`${nodeSources[declared[0]!]!.join(", ")} declares ${declared.join(", ")}; Journey Mesh performs only generated materialisations, so remove authored materialisations from model documents`);
}

/**
 * The part of a generated document that one journey item performs. Given the IDs of its ways, those are taken, and each
 * must be declared and be about a transition the journey takes. Without them, the ways of the transitions the journey
 * takes are. Another item's way can name a modality that this graph does not declare, so it is never read here.
 */
export function materialisationsFor(performed: ReadonlySet<string>, ways: readonly string[] | undefined, document: UjgDocument): UjgDocument {
  const nodes = document.nodes ?? [];
  const declared = new Map(nodes.filter(isMaterialization).map((item) => [item["@id"], item]));
  const about = (item: UjgNode) => performed.has(item.materializationTransition as string);
  const taken = ways === undefined ? [...declared.values()].filter(about) : ways.map((id) => {
    const item = declared.get(id) ?? invalid(`${id} is named as performed by this journey, but the document does not declare it`);
    return about(item) ? item : invalid(`${id} is named as performed by this journey, but it is about ${item.materializationTransition as string}, which the journey does not take`);
  });
  const takenIds = new Set(taken.map((item) => item["@id"]));
  const foreign = new Set([...declared.values()].filter((item) => !takenIds.has(item["@id"])).flatMap((item) => [item["@id"], ...refs(item.materializationSteps)]));
  return { ...document, nodes: nodes.filter((item) => !foreign.has(item["@id"])) };
}

export function materialisationDocument(testId: string, derived: readonly DerivedMovement[]): UjgJsonDocument {
  const nodes = new Map<string, Json>();
  const intended = new Map<string, Readonly<{ id: string; at: string }>>();
  for (const { graph, movement, ways } of derived) {
    const context = movementContext(nodes, graph, movement);
    const { id, slot } = declare(nodes, graph, "TransitionMaterialization", context, ways.canonical);
    const at = movement.id;
    const other = intended.get(slot);
    if (other && other.id !== id) {
      unsupported(`${movement.transition.id} is performed through ${ways.canonical.modalityId} with different steps at ${other.at} and at ${at}, and the model can declare only one intended way`);
    }
    if (!other) intended.set(slot, { id, at });
    for (const fallback of ways.fallbacks) declare(nodes, graph, "FallbackTransitionMaterialization", context, fallback);
  }
  return {
    "@context": contexts.map((module) => `${contextRoot}${module}.context.jsonld`),
    id: `urn:journey-mesh:materialisations:${encodeURIComponent(testId)}`, type: "UJGDocument", nodes: [...nodes.values()]
  };
}

/**
 * What tells one materialization of a transition from another. The source State counts only where several offer the
 * transition. The members at its ends count where it has any: the same movement between other members is another one.
 */
function movementContext(nodes: Map<string, Json>, graph: ResolvedUjgDocumentGraph, { transition, direction, sourceStates, sourceLocator, destinationLocator }: RequiredMovement): Json {
  const offering = edGraph(graph).offering.get(transition.id) ?? [];
  const source = offering.length > 1 ? offering.find((state) => sourceStates.includes(state)) : undefined;
  return {
    materializationTransition: transition.id,
    ...(direction ? { materializationDirection: documentIri(`operability:${direction}`) } : {}),
    ...(source ? { materializationSourceState: source } : {}),
    ...(sourceLocator ? { materializationSourceLocator: endpointFor(nodes, graph, sourceLocator) } : {}),
    ...(destinationLocator ? { materializationDestinationLocator: endpointFor(nodes, graph, destinationLocator) } : {})
  };
}

/**
 * The locator of a member that a movement lies at or in, inside the members around it. Each is the model's own where it
 * declares it, else the one its page was read as.
 */
function endpointFor(nodes: Map<string, Json>, graph: ResolvedUjgDocumentGraph, { locator, within }: ResolvedEndpoint): string {
  return locate(nodes, graph, { ...(edGraph(graph).index.has(locator.id) ? { declared: locator.id } : readAs(locator)), within }, locator.id);
}

/**
 * The IRI of a locator found inside the members around it. Inside others it is a locator of its own, named by where it
 * is: the same control in another member is another locator, and a movement at it is another movement.
 */
function locate(nodes: Map<string, Json>, graph: ResolvedUjgDocumentGraph, { within = [], ...locator }: DerivedLocator, id = iri("locator", locator)): string {
  const { index } = edGraph(graph);
  const identified = "declared" in locator ? locator.declared : id;
  if (!within.length) return locatorFor(nodes, locator, identified);
  const around = within.map((item) => index.has(item.id) ? item.id : locatorFor(nodes, readAs(item), item.id));
  const scoped = scopedLocatorIri({ within: around, locator: identified });
  const accessible = (iri: string) => !index.has(iri) || has(index.get(iri)!, "AccessibleLocator");
  if (![...around, identified].every(accessible)) {
    return add(nodes, { id: scoped, type: "CustomLocator", extensions: { [scopedLocatorExtension]: { within: around, locator: locatorFor(nodes, locator, identified) } satisfies ScopedLocator } });
  }
  // A locator of the model is declared again with the members around it as contexts; one read from a page is declared so.
  const own = index.get(identified);
  if (!own) return locatorFor(nodes, locator, scoped, around);
  const { "@id": _id, "@type": _type, ...constraints } = own;
  return add(nodes, { ...constraints, id: scoped, type: "AccessibleLocator", contextLocators: [...around, ...refs(constraints.contextLocators)] });
}

/** What a page showed of an object that no locator of the model declares. */
function readAs({ id, role, accessibleName, features }: ResolvedAccessibleLocator): DerivedLocator {
  return { role: role ?? invalid(`${id} is read from a page, so it has a role`), ...(accessibleName === undefined ? {} : { accessibleName }), features: Object.fromEntries(features.map(({ name, value }) => [name, value])) };
}

function declare(
  nodes: Map<string, Json>, graph: ResolvedUjgDocumentGraph, type: MaterializationType, context: Json,
  { label, modalityId, start, steps }: DerivedMaterialisation
): Readonly<{ id: string; slot: string }> {
  const id = iri("materialisation", { type, context, label, modalityId, start, steps });
  const stepIds = steps.map((_step, index) => `${id}:step:${index + 1}`);
  steps.forEach((step, index) => add(nodes, stepNode(nodes, graph, step, stepIds[index]!, stepIds[index - 1])));
  const startId = start ? locate(nodes, graph, start) : undefined;
  add(nodes, {
    id, type, label, ...context, materializationModality: documentIri(modalityId),
    ...(startId ? { materializationStartLocator: startId } : {}),
    materializationSteps: stepIds
  });
  return { id, slot: canonicalJson([context, modalityId, startId ?? null]) };
}

const stepTypes = { move: "MoveStep", activation: "ActivationStep", shortcut: "ShortcutStep" } as const satisfies Record<DerivedStep["kind"], string>;

function stepNode(nodes: Map<string, Json>, graph: ResolvedUjgDocumentGraph, step: DerivedStep, id: string, previous: string | undefined): Json {
  return {
    id, type: stepTypes[step.kind],
    ...(step.kind === "move" ? { stepMoveKind: documentIri(step.moveKindId) } : {}),
    ...(previous ? { previousStep: previous } : {}),
    ...(step.kind === "shortcut" && step.extensions ? { extensions: step.extensions } : {}),
    ...(step.locator ? { stepLocator: locate(nodes, graph, step.locator) } : {})
  };
}

function add(nodes: Map<string, Json>, node: Json & { id?: unknown }): string {
  nodes.set(node.id as string, node);
  return node.id as string;
}

/** The IRI of a locator, which is declared here unless the authored model declares it, inside the locators `within` where it has them. */
function locatorFor(nodes: Map<string, Json>, locator: DerivedLocator, id = iri("locator", locator), within: readonly string[] = []): string {
  if ("declared" in locator) return locator.declared;
  const { role, accessibleName, features } = locator;
  let name: string | undefined;
  if (accessibleName !== undefined) {
    // The name was read from the page or screen, so its language is not known.
    const locale = add(nodes, { id: "urn:journey-mesh:locale:undetermined", type: "Locale", localeCode: "und" });
    name = add(nodes, { id: iri("message", accessibleName), type: "MessageMeta", defaultLocale: locale });
    add(nodes, { id: `${name}:value`, type: "Message", messageMeta: name, locale, messageValue: accessibleName });
  }
  const accessibleFeatures = Object.entries(features).map(([featureName, value]) =>
    add(nodes, { id: iri("feature", [featureName, value]), type: "AccessibleFeature", accessibleFeatureName: featureName, accessibleFeatureValue: value }));
  return add(nodes, {
    id, type: "AccessibleLocator", role,
    ...(name ? { accessibleName: name } : {}),
    ...(accessibleFeatures.length ? { accessibleFeatures } : {}),
    ...(within.length ? { contextLocators: within } : {})
  });
}
