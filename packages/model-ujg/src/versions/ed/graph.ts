import { types, type ResolvedUjgDocumentGraph, type UjgNode } from "../../document.js";
import { invalid } from "../../errors.js";
import { superclasses } from "./terms.js";
import { isInternalStandardId, isReservedStandardIri, standardNodes } from "./vocabulary.js";

export type EdIndex = ReadonlyMap<string, UjgNode>;
/** The nodes that list each node. */
export type Listings = ReadonlyMap<string, readonly string[]>;
/** A validated-so-far view of a document graph that the structural rules share. */
export type EdGraph = Readonly<{
  index: EdIndex;
  nodes: readonly UjgNode[];
  ofType(type: string): UjgNode[];
  /** The Journeys whose `entries`, `states` or `exits` list each node. */
  owners: Readonly<{ entries: Listings; states: Listings; exits: Listings }>;
  /** The States whose `toEntryTransitions` list each entry transition. */
  offering: Listings;
}>;
export type NodeRule = (item: UjgNode, graph: EdGraph) => void;
export type GraphRule = (graph: EdGraph) => void;

/** Whether a node has a class, directly or through a superclass. */
export const has = (item: UjgNode, type: string) => types(item).some((own) => own === type || (superclasses[own] ?? []).includes(type));
/** The values of a reference property: none, one, or a set. */
export const refs = (value: unknown): string[] => value === undefined ? [] : Array.isArray(value) ? value as string[] : [value as string];

export function node(index: EdIndex, id: unknown, allowed?: readonly string[]): UjgNode {
  if (typeof id !== "string") invalid(`Expected one reference, got ${JSON.stringify(id)}`);
  const found = index.get(id);
  if (!found) invalid(`Missing UJG node ${id}`);
  if (allowed && !allowed.some((type) => has(found, type))) invalid(`${id} must reference ${allowed.join(" or ")}`);
  return found;
}

export function edGraph(graph: ResolvedUjgDocumentGraph): EdGraph {
  const index = indexGraph(graph);
  const ofType = (type: string) => graph.nodes.filter((item) => has(item, type));
  const journeys = ofType("Journey");
  return {
    index, nodes: graph.nodes, ofType,
    owners: { entries: listings(journeys, "entries"), states: listings(journeys, "states"), exits: listings(journeys, "exits") },
    offering: listings(ofType("State"), "toEntryTransitions")
  };
}

function indexGraph(graph: ResolvedUjgDocumentGraph): Map<string, UjgNode> {
  const index = new Map(standardNodes.map((item) => [item["@id"], item]));
  for (const item of graph.nodes) {
    const standard = index.get(item["@id"]);
    if (standard && !has(item, standard["@type"] as string)) invalid(`${item["@id"]} cannot redefine a standard individual`);
    if (isReservedStandardIri(item["@id"]) && !standard) invalid(`Unknown reserved standard individual ${item["@id"]}; use a producer IRI`);
    if (isInternalStandardId(item["@id"])) invalid(`${item["@id"]} collides with an internal standard identifier; use ujg${item["@id"]} or a producer IRI`);
    index.set(item["@id"], item);
  }
  return index;
}

function listings(nodes: readonly UjgNode[], key: string): Listings {
  const result = new Map<string, string[]>();
  for (const item of nodes) for (const ref of refs(item[key])) result.set(ref, [...result.get(ref) ?? [], item["@id"]]);
  return result;
}
