// Graph structural rules: what makes Journeys, their vertices and their transitions well-formed.
import type { UjgNode } from "../../../document.js";
import { invalid } from "../../../errors.js";
import { has, node, refs, type EdGraph, type GraphRule, type Listings, type NodeRule } from "../graph.js";
import { classes } from "../terms.js";
import { requires } from "./core.js";

const checkRequired = requires({
  Journey: ["entries", "states"], JourneyEntry: ["state"], CompositeState: ["subjourneys", "label"], JourneyEntryIndex: ["entries"],
  Transition: ["from", "to"], AdjacentTransition: ["from", "to"], CompositionTransition: ["toEntry"], StateCollection: ["memberState"]
});

const graphClasses = Object.keys(classes).filter((type) => classes[type] === "graph");

/** Graph CompositeState rule 2, JourneyExit rule 6 and CompositionTransition rule 9: classes that exclude each other. */
const checkExclusiveClasses: NodeRule = (item) => {
  const vertex = ["State", "CompositeState", "JourneyExit"].filter((type) => has(item, type));
  if (vertex.length > 1) invalid(`${item["@id"]} has incompatible vertex types`);
  if (has(item, "CompositionTransition") && graphClasses.filter((type) => has(item, type)).length > 1) invalid(`${item["@id"]}: a CompositionTransition cannot also have another Graph class`);
};

/** Graph AdjacentTransition: no command, condition, effect or entry/exit selection, and never into an exit. */
const checkAdjacency: NodeRule = (item, graph) => {
  if (!has(item, "AdjacentTransition")) return;
  if (["command", "condition", "effect", "fromExit", "toEntry"].some((key) => item[key] !== undefined)) invalid(`${item["@id"]}: AdjacentTransition cannot declare command, condition, effect, or entry/exit selection`);
  node(graph.index, item.to, ["State", "CompositeState"]);
};

/** Graph rule 6 of reference resolution: an Outgoing or InvokingTransition declares exactly one destination. */
const checkEntryTransition: NodeRule = (item) => {
  if (!has(item, "OutgoingTransition") && !has(item, "InvokingTransition")) return;
  if (Number(item.toEntry !== undefined) + Number(item.entrySelector !== undefined) !== 1) invalid(`${item["@id"]}: entry transition requires exactly one destination`);
};

export const graphNodeRules: readonly NodeRule[] = [checkRequired, checkExclusiveClasses, checkAdjacency, checkEntryTransition];

/** Graph Journey rules 2-3 and JourneyEntry rule 2: entries, defaults and local transitions stay inside the Journey. */
const checkJourneys: GraphRule = (graph) => {
  for (const journey of graph.ofType("Journey")) {
    const entries = refs(journey.entries), states = refs(journey.states), exits = refs(journey.exits);
    if (journey.defaultEntry !== undefined && !entries.includes(journey.defaultEntry as string)) invalid(`${journey["@id"]}.defaultEntry must belong to entries`);
    for (const ref of entries) if (!states.includes(node(graph.index, ref).state as string)) invalid(`${ref}.state must belong to ${journey["@id"]}.states`);
    for (const ref of refs(journey.transitions)) {
      const transition = node(graph.index, ref);
      if (!states.includes(transition.from as string) || ![...states, ...exits].includes(transition.to as string)) invalid(`${ref}: transition endpoints must belong to ${journey["@id"]}`);
    }
  }
};

/** Graph Journey rule 7, JourneyEntry rule 3, JourneyExit rule 1 and JourneyEntryIndex rule 2. */
const checkOwnership: GraphRule = (graph) => {
  const exactlyOne = (owners: Listings, type: string, what: string) => {
    for (const item of graph.ofType(type)) if ((owners.get(item["@id"]) ?? []).length !== 1) invalid(`${item["@id"]} must be listed in exactly one Journey's ${what}`);
  };
  exactlyOne(graph.owners.entries, "JourneyEntry", "entries");
  exactlyOne(graph.owners.exits, "JourneyExit", "exits");
  for (const [state, journeys] of graph.owners.states) if (journeys.length > 1) invalid(`${state} belongs to more than one Journey`);
};

/** Graph reference resolution rule 4: `toEntry` and `fromExit` on a Transition resolve through one child Journey. */
const checkChildSelection: GraphRule = (graph) => {
  for (const item of graph.ofType("Transition")) {
    for (const [property, endpoint, membership] of [["fromExit", "from", "exits"], ["toEntry", "to", "entries"]] as const) {
      if (item[property] === undefined) continue;
      const composite = node(graph.index, item[endpoint], ["CompositeState"]);
      const children = refs(composite.subjourneys).map((ref) => node(graph.index, ref));
      if (children.filter((child) => refs(child[membership]).includes(item[property] as string)).length !== 1) invalid(`${item["@id"]}.${property} must belong to one referenced child Journey`);
    }
  }
};

/** Graph reference resolution rule 8: an invoked Journey declares an exit. */
const checkInvokedExits: GraphRule = (graph) => {
  for (const item of graph.ofType("InvokingTransition")) {
    const candidates = item.toEntry === undefined
      ? refs(node(graph.index, item.entrySelector).candidateJourneys)
      : graph.owners.entries.get(item.toEntry as string) ?? [];
    for (const journey of candidates) if (!refs(node(graph.index, journey).exits).length) invalid(`${item["@id"]}: invoked Journeys must declare an exit`);
  }
};

/** Graph CompositionTransition rules 2 and 8 and reference resolution rule 11. */
const checkCompositionTransitions: GraphRule = (graph) => {
  for (const item of graph.ofType("CompositionTransition")) {
    const offering = graph.offering.get(item["@id"]);
    if (!offering) invalid(`${item["@id"]} must be listed in toEntryTransitions of a State`);
    const owning = new Set(offering.map((state) => owningComposite(graph, item, state)));
    if (owning.size !== 1) invalid(`${item["@id"]} must have exactly one owning CompositeState`);
  }
};

function owningComposite(graph: EdGraph, transition: UjgNode, source: string): string {
  const sourceJourneys = graph.owners.states.get(source) ?? [];
  if (sourceJourneys.length !== 1) invalid(`${transition["@id"]}: source ${source} must belong to one Journey`);
  const composites = graph.ofType("CompositeState").filter((composite) => refs(composite.subjourneys).includes(sourceJourneys[0]));
  if (composites.length !== 1) invalid(`${transition["@id"]}: the Journey of ${source} must be a child of exactly one CompositeState`);
  const target = graph.owners.entries.get(transition.toEntry as string) ?? [];
  const children = refs(composites[0].subjourneys);
  if (target.length !== 1 || target[0] === sourceJourneys[0] || !children.includes(target[0])) invalid(`${transition["@id"]}.toEntry must belong to a distinct direct child Journey of ${composites[0]["@id"]}`);
  return composites[0]["@id"];
}

/** Graph StateCollection rules: one collection per member, whose member transitions connect members only. */
const checkStateCollections: GraphRule = (graph) => {
  const collections = graph.ofType("StateCollection");
  const listed = new Set(graph.ofType("Journey").flatMap((journey) => refs(journey.transitions)));
  for (const item of collections) {
    const member = item.memberState as string;
    if (!graph.owners.states.has(member)) invalid(`${item["@id"]}: collection member has no owning Journey`);
    if (collections.filter((collection) => collection.memberState === member).length !== 1) invalid(`${member}: only one StateCollection is allowed`);
    for (const ref of refs(item.memberTransitions)) {
      const transition = node(graph.index, ref);
      if (transition.from !== member || transition.to !== member || listed.has(ref)) invalid(`${ref}: member transitions must connect members and cannot appear in transitions`);
    }
  }
  const members = new Set(collections.flatMap((collection) => refs(collection.memberTransitions)));
  for (const item of graph.ofType("AdjacentTransition")) if (item.from === item.to && !members.has(item["@id"])) invalid(`${item["@id"]}: a self adjacency must be a member transition`);
};

export const graphRules: readonly GraphRule[] = [
  checkJourneys, checkOwnership, checkChildSelection, checkInvokedExits, checkCompositionTransitions, checkStateCollections
];
