// Builds the typed model from a structurally valid ED document graph. This is the only place below the document
// edge that reads node properties by their ED term names.
import type { ResolvedUjgDocumentGraph, UjgNode } from "../document.js";
import { edGraph, has, refs, type EdGraph } from "../versions/ed/graph.js";
import { orderedSteps as orderedMaterializationSteps } from "../versions/ed/rules/operability.js";
import { orderedSteps as orderedScenarioSteps } from "../versions/ed/rules/scenario.js";
import { crossings } from "./local-edges.js";
import type { Id, UjgModel } from "./model.js";

const one = (item: UjgNode, key: string) => item[key] as Id | undefined;
const text = (item: UjgNode, key: string) => typeof item[key] === "string" ? item[key] as string : undefined;
const labeled = (item: UjgNode) => {
  const label = text(item, "label");
  return label === undefined ? { id: item["@id"] } : { id: item["@id"], label };
};
const optional = <K extends string, V>(key: K, value: V | undefined) => (value === undefined ? {} : { [key]: value }) as Partial<Record<K, V>>;
const extensions = (item: UjgNode) => optional("extensions", item.extensions as Readonly<Record<string, unknown>> | undefined);

type Builder = (item: UjgNode, graph: EdGraph) => unknown;
type TableName = Exclude<keyof UjgModel, "documentId" | "specVersion" | "nodeSources">;

/** For each model table: the class whose nodes fill it and how one node becomes a record. */
const builders: ReadonlyArray<readonly [TableName, string, Builder]> = [
  ["journeys", "Journey", (item) => ({ ...labeled(item), entries: refs(item.entries), ...optional("defaultEntry", one(item, "defaultEntry")), states: refs(item.states), transitions: refs(item.transitions), exits: refs(item.exits) })],
  ["entries", "JourneyEntry", (item, graph) => ({ ...labeled(item), journey: graph.owners.entries.get(item["@id"])![0], state: one(item, "state")! })],
  ["vertices", "State", (item, graph) => ({ ...labeled(item), ...owner(item, graph), kind: "state", toEntryTransitions: refs(item.toEntryTransitions) })],
  ["vertices", "CompositeState", (item, graph) => ({ ...labeled(item), ...owner(item, graph), kind: "composite", subjourneys: refs(item.subjourneys) })],
  ["vertices", "JourneyExit", (item, graph) => ({ ...labeled(item), journey: graph.owners.exits.get(item["@id"])![0], kind: "exit" })],
  ["transitions", "Transition", (item) => transition(item, "transition")],
  ["transitions", "AdjacentTransition", (item) => transition(item, "adjacent")],
  ["entryTransitions", "CompositionTransition", (item, graph) => entryTransition(item, graph, "composition")],
  ["entryTransitions", "OutgoingTransition", (item, graph) => entryTransition(item, graph, "outgoing")],
  ["entryTransitions", "InvokingTransition", (item, graph) => entryTransition(item, graph, "invoking")],
  ["stateCollections", "StateCollection", (item) => ({ ...labeled(item), member: one(item, "memberState")!, memberTransitions: refs(item.memberTransitions) })],
  ["commands", "Command", labeled],
  ["scenarios", "Scenario", (item, graph) => ({ ...labeled(item), steps: orderedScenarioSteps(graph, item["@id"]).map((step) => step["@id"]) })],
  ["steps", "Step", (item, graph) => ({ ...labeled(item), scenario: one(item, "scenario")!, subject: one(item, "subject")!, subjectKind: has(graph.index.get(one(item, "subject")!)!, "Scenario") ? "scenario" : "composite", conditions: refs(item.conditions) })],
  ["conditions", "Condition", labeled],
  ["conditionSets", "ConditionalTransitionSet", (item) => ({ ...labeled(item), transitions: refs(item.conditionTransitions) })],
  ["personas", "Persona", (item) => ({ ...labeled(item), touchpoints: refs(item.touchpoints) })],
  ["touchpoints", "Touchpoint", (item) => ({ ...labeled(item), journeys: refs(item.journeys), ...optional("channel", text(item, "channel")) })],
  ["surfaces", "Surface", (item) => ({ ...labeled(item), graphNode: one(item, "graphNode")! })],
  ["observationBindings", "ObservationBinding", (item) => ({ ...labeled(item), surface: one(item, "observeSurface")!, event: one(item, "observationEvent")!, ...optional("expectedMatchCount", item.expectedMatchCount as number | undefined), locators: refs(item.locators), ...optional("instanceResolver", one(item, "surfaceInstanceResolver")) })],
  ["observationEvents", "ObservationEvent", (item) => ({ ...labeled(item), requiredInputModalityProfiles: refs(item.requiredInputModalityProfiles) })],
  ["inputModalityProfiles", "InputModalityProfile", (item) => ({ ...labeled(item), modalities: refs(item.inputModalities) })],
  ["inputModalities", "InputModality", labeled],
  ["locators", "AccessibleLocator", (item) => ({ ...labeled(item), kind: "accessible", ...optional("role", text(item, "role")), ...optional("accessibleName", one(item, "accessibleName")), ...optional("accessibleDescription", one(item, "accessibleDescription")), features: refs(item.accessibleFeatures), relations: refs(item.accessibleRelations), contexts: refs(item.contextLocators) })],
  ["locators", "CustomLocator", (item) => ({ ...labeled(item), kind: "custom", ...extensions(item) })],
  ["features", "AccessibleFeature", (item) => ({ ...labeled(item), ...optional("name", text(item, "accessibleFeatureName")), ...optional("value", text(item, "accessibleFeatureValue")) })],
  ["instanceResolvers", "SurfaceInstanceResolver", (item) => ({ ...labeled(item), feature: one(item, "instanceKeyFeature")! })],
  ["entryBindings", "EntryBinding", (item) => ({ ...labeled(item), entry: one(item, "entry")!, value: text(item, "bindingValue")! })],
  ["materializations", "TransitionMaterialization", (item, graph) => ({ ...labeled(item), ...extensions(item), transition: one(item, "materializationTransition")!, modality: one(item, "materializationModality")!, steps: orderedMaterializationSteps(graph.index, item).map((step) => step["@id"]), ...optional("startLocator", one(item, "materializationStartLocator")), ...optional("sourceState", one(item, "materializationSourceState")), ...optional("direction", one(item, "materializationDirection")) })],
  ["materializationSteps", "MoveStep", (item) => step(item, "move")],
  ["materializationSteps", "ActivationStep", (item) => step(item, "activation")],
  ["materializationSteps", "ShortcutStep", (item) => step(item, "shortcut")],
  ["moveKinds", "FocusMoveKind", (item) => ({ ...labeled(item), kind: "focus" })],
  ["moveKinds", "MoveKind", (item) => ({ ...labeled(item), kind: "move" })],
  ["effects", "Effect", (item) => ({ ...labeled(item), produced: refs(item.producedResources), consumed: refs(item.consumedResources) })],
  ["effectResources", "EffectResource", labeled],
  ["artifacts", "Artifact", (item) => ({ ...labeled(item), ...optional("name", one(item, "name")), ...optional("sourceTouchpoint", one(item, "sourceTouchpoint")), targetTouchpoints: refs(item.targetTouchpoints) })],
  ["messageMetas", "MessageMeta", (item) => ({ ...labeled(item), ...optional("defaultLocale", one(item, "defaultLocale")) })],
  ["messages", "Message", (item) => ({ ...labeled(item), ...optional("meta", one(item, "messageMeta")), ...optional("locale", one(item, "locale")), ...optional("value", text(item, "messageValue")) })],
  ["locales", "Locale", (item) => ({ ...labeled(item), ...optional("code", text(item, "localeCode")) })],
  ["entryIndexes", "JourneyEntryIndex", (item) => ({ ...labeled(item), entries: refs(item.entries) })]
];

function owner(item: UjgNode, graph: EdGraph) {
  return optional("journey", graph.owners.states.get(item["@id"])?.[0]);
}

function transition(item: UjgNode, kind: "transition" | "adjacent") {
  const from = one(item, "from")!, to = one(item, "to")!;
  return {
    ...labeled(item), kind, from, to, ...(kind === "adjacent" ? { crossings: crossings(from, to) } : {}),
    ...optional("command", one(item, "command")), ...optional("condition", one(item, "condition")), ...optional("effect", one(item, "effect")),
    ...optional("fromExit", one(item, "fromExit")), ...optional("toEntry", one(item, "toEntry"))
  };
}

function entryTransition(item: UjgNode, graph: EdGraph, kind: "composition" | "outgoing" | "invoking") {
  const sources = graph.ofType("State").filter((state) => refs(state.toEntryTransitions).includes(item["@id"])).map((state) => state["@id"]);
  return {
    ...labeled(item), kind, sources,
    ...optional("toEntry", one(item, "toEntry")), ...optional("entrySelector", one(item, "entrySelector")),
    ...optional("command", one(item, "command")), ...optional("condition", one(item, "condition")), ...optional("effect", one(item, "effect"))
  };
}

function step(item: UjgNode, kind: "move" | "activation" | "shortcut") {
  return {
    ...labeled(item), ...extensions(item), kind,
    ...optional("previous", one(item, "previousStep")), ...optional("locator", one(item, "stepLocator")), ...optional("moveKind", one(item, "stepMoveKind"))
  };
}

/** The model of a graph that ED validation has accepted. */
export function buildUjgModel(input: ResolvedUjgDocumentGraph): UjgModel {
  const graph = edGraph(input);
  const tables = new Map<TableName, Map<Id, unknown>>();
  for (const [name, type, build] of builders) {
    const table = tables.get(name) ?? new Map<Id, unknown>();
    tables.set(name, table);
    for (const item of graph.index.values()) if (has(item, type)) table.set(item["@id"], Object.freeze(build(item, graph)));
  }
  return Object.freeze({
    documentId: input.root["@id"], specVersion: input.specVersion, nodeSources: input.nodeSources,
    ...Object.fromEntries([...tables].map(([name, table]) => [name, table]))
  }) as UjgModel;
}
