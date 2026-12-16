// Builds the typed model from a structurally valid ED document graph, one specification domain at a time. Past this
// edge no code reads node properties by their ED term names.
import type { ResolvedUjgDocumentGraph, UjgNode } from "../../document.js";
import type { GraphModel, ModelEntryTransition, ModelTransition, ModelVertex } from "../../graph/model.js";
import type { UjgModel } from "../../model/model.js";
import type { ArtifactModel } from "../../modules/artifact.js";
import type { ConditionModel } from "../../modules/condition.js";
import type { Extensible, Id, Labeled, Table } from "../../modules/core.js";
import type { EffectModel } from "../../modules/effect.js";
import type { EntryBindingModel } from "../../modules/entry-binding.js";
import type { LocalizationModel } from "../../modules/l10n.js";
import type { ModelLocator, ObservabilityModel } from "../../modules/observability.js";
import type { ModelMaterialization, ModelMaterializationStep, ModelMoveKind, OperabilityModel } from "../../modules/operability.js";
import type { ScenarioModel } from "../../modules/scenario.js";
import type { SurfaceModel } from "../../surface/model.js";
import { edGraph, has, refs, type EdGraph } from "./graph.js";
import { orderedSteps as orderedMaterializationSteps } from "./rules/operability.js";
import { orderedSteps as orderedScenarioSteps } from "./rules/scenario.js";
import { internalStandardId } from "./vocabulary.js";

/** The reference a valid node of its class always declares under `key`. */
const one = (item: UjgNode, key: string) => item[key] as Id;
const text = (item: UjgNode, key: string) => typeof item[key] === "string" ? item[key] : undefined;
const optional = <K extends string, V>(key: K, value: V | undefined) => (value === undefined ? {} : { [key]: value }) as { readonly [P in K]?: V };
/** A reference a node may declare, under the record's name for it: the term itself unless `term` differs. */
const reference = <K extends string>(item: UjgNode, name: K, term: string = name) => optional(name, item[term] as Id | undefined);
const idOf = (item: UjgNode): Id => internalStandardId(item["@id"]);
const labeled = (item: UjgNode): Labeled => ({ id: idOf(item), ...optional("label", text(item, "label")) });
const extensions = (item: UjgNode): Extensible => optional("extensions", item.extensions as Extensible["extensions"]);

/** The records of a class, frozen, in the order of the document graph's index: standard individuals first. */
const records = <T extends Labeled>(graph: EdGraph, type: string, record: (item: UjgNode) => T): Table<T> =>
  new Map([...graph.index.values()].filter((item) => has(item, type)).map((item) => [idOf(item), Object.freeze(record(item))]));
const union = <T>(...tables: readonly Table<T>[]): Table<T> => new Map(tables.flatMap((table) => [...table]));
/** For each node that declares `key`, what it references: a relationship that the domain defining the term owns. */
const relationship = (graph: EdGraph, key: string): Table<Id> =>
  new Map(graph.nodes.filter((item) => item[key] !== undefined).map((item) => [item["@id"], one(item, key)]));

function buildGraph(graph: EdGraph): GraphModel {
  const { owners, offering } = graph;
  const vertex = (item: UjgNode) => ({ ...labeled(item), ...optional("journey", owners.states.get(item["@id"])?.[0]) });
  const transition = (kind: ModelTransition["kind"]) => (item: UjgNode): ModelTransition => ({
    ...labeled(item), kind, from: one(item, "from"), to: one(item, "to"), ...reference(item, "command"), ...reference(item, "fromExit"), ...reference(item, "toEntry")
  });
  const entryTransition = (kind: ModelEntryTransition["kind"]) => (item: UjgNode): ModelEntryTransition => ({
    ...labeled(item), kind, sources: offering.get(item["@id"]) ?? [], ...reference(item, "toEntry"), ...reference(item, "entrySelector"), ...reference(item, "command")
  });
  return {
    journeys: records(graph, "Journey", (item) => ({
      ...labeled(item), entries: refs(item.entries), ...reference(item, "defaultEntry"), states: refs(item.states), transitions: refs(item.transitions), exits: refs(item.exits)
    })),
    entries: records(graph, "JourneyEntry", (item) => ({ ...labeled(item), journey: owners.entries.get(item["@id"])![0]!, state: one(item, "state") })),
    vertices: union<ModelVertex>(
      records(graph, "State", (item) => ({ ...vertex(item), kind: "state", toEntryTransitions: refs(item.toEntryTransitions) })),
      records(graph, "CompositeState", (item) => ({ ...vertex(item), kind: "composite", subjourneys: refs(item.subjourneys) })),
      records(graph, "JourneyExit", (item) => ({ ...labeled(item), journey: owners.exits.get(item["@id"])![0]!, kind: "exit" }))
    ),
    transitions: union(records(graph, "Transition", transition("transition")), records(graph, "AdjacentTransition", transition("adjacent"))),
    entryTransitions: union(
      records(graph, "CompositionTransition", entryTransition("composition")),
      records(graph, "OutgoingTransition", entryTransition("outgoing")),
      records(graph, "InvokingTransition", entryTransition("invoking"))
    ),
    stateCollections: records(graph, "StateCollection", (item) => ({ ...labeled(item), member: one(item, "memberState"), memberTransitions: refs(item.memberTransitions) })),
    commands: records(graph, "Command", labeled),
    entryIndexes: records(graph, "JourneyEntryIndex", (item) => ({ ...labeled(item), entries: refs(item.entries) })),
    entrySelectors: records(graph, "EntrySelector", (item) => ({ ...labeled(item), candidateJourneys: refs(item.candidateJourneys) }))
  };
}

const buildSurface = (graph: EdGraph): SurfaceModel => ({
  personas: records(graph, "Persona", (item) => ({ ...labeled(item), touchpoints: refs(item.touchpoints) })),
  touchpoints: records(graph, "Touchpoint", (item) => ({ ...labeled(item), journeys: refs(item.journeys), ...optional("channel", text(item, "channel")) })),
  surfaces: records(graph, "Surface", (item) => ({ ...labeled(item), graphNode: one(item, "graphNode") }))
});

const buildCondition = (graph: EdGraph): ConditionModel => ({
  conditions: records(graph, "Condition", labeled),
  conditionSets: records(graph, "ConditionalTransitionSet", (item) => ({ ...labeled(item), transitions: refs(item.conditionTransitions) })),
  guards: relationship(graph, "condition")
});

const buildScenario = (graph: EdGraph): ScenarioModel => ({
  scenarios: records(graph, "Scenario", (item) => ({ ...labeled(item), steps: orderedScenarioSteps(graph, item["@id"]).map((step) => step["@id"]) })),
  steps: records(graph, "Step", (item) => {
    const subject = one(item, "subject");
    return { ...labeled(item), scenario: one(item, "scenario"), subject, subjectKind: has(graph.index.get(subject)!, "Scenario") ? "scenario" : "composite", conditions: refs(item.conditions) };
  })
});

const buildLocalization = (graph: EdGraph): LocalizationModel => ({
  messageMetas: records(graph, "MessageMeta", (item) => ({ ...labeled(item), ...reference(item, "defaultLocale") })),
  messages: records(graph, "Message", (item) => ({ ...labeled(item), ...reference(item, "meta", "messageMeta"), ...reference(item, "locale"), ...optional("value", text(item, "messageValue")) })),
  locales: records(graph, "Locale", (item) => ({ ...labeled(item), ...optional("code", text(item, "localeCode")) }))
});

const buildObservability = (graph: EdGraph): ObservabilityModel => ({
  observationBindings: records(graph, "ObservationBinding", (item) => ({
    ...labeled(item), surface: one(item, "observeSurface"), event: one(item, "observationEvent"), ...optional("expectedMatchCount", item.expectedMatchCount as number | undefined),
    locators: refs(item.locators), ...reference(item, "instanceResolver", "surfaceInstanceResolver")
  })),
  observationEvents: records(graph, "ObservationEvent", (item) => ({ ...labeled(item), requiredInputModalityProfiles: refs(item.requiredInputModalityProfiles) })),
  inputModalityProfiles: records(graph, "InputModalityProfile", (item) => ({ ...labeled(item), modalities: refs(item.inputModalities).map(internalStandardId) })),
  inputModalities: records(graph, "InputModality", labeled),
  locators: union<ModelLocator>(
    records(graph, "AccessibleLocator", (item) => ({
      ...labeled(item), kind: "accessible", ...optional("role", text(item, "role")), ...reference(item, "accessibleName"), ...reference(item, "accessibleDescription"),
      features: refs(item.accessibleFeatures), relations: refs(item.accessibleRelations), contexts: refs(item.contextLocators)
    })),
    records(graph, "CustomLocator", (item) => ({ ...labeled(item), kind: "custom", ...extensions(item) }))
  ),
  features: records(graph, "AccessibleFeature", (item) => ({ ...labeled(item), ...optional("name", text(item, "accessibleFeatureName")), ...optional("value", text(item, "accessibleFeatureValue")) })),
  instanceResolvers: records(graph, "SurfaceInstanceResolver", (item) => ({ ...labeled(item), feature: one(item, "instanceKeyFeature") })),
  observableConditions: records(graph, "ObservableCondition", (item) => ({ ...labeled(item), collection: one(item, "collection"), locators: refs(item.locators) }))
});

function buildOperability(graph: EdGraph): OperabilityModel {
  const step = (kind: ModelMaterializationStep["kind"]) => (item: UjgNode): ModelMaterializationStep => ({
    ...labeled(item), ...extensions(item), kind, ...reference(item, "previous", "previousStep"), ...reference(item, "locator", "stepLocator"),
    ...optional("moveKind", item.stepMoveKind === undefined ? undefined : internalStandardId(item.stepMoveKind as Id))
  });
  const materialization = (item: UjgNode): ModelMaterialization => ({
    ...labeled(item), ...extensions(item), transition: one(item, "materializationTransition"), modality: internalStandardId(one(item, "materializationModality")),
    steps: orderedMaterializationSteps(graph.index, item).map((ordered) => ordered["@id"]),
    ...reference(item, "startLocator", "materializationStartLocator"),
    ...reference(item, "sourceLocator", "materializationSourceLocator"),
    ...reference(item, "destinationLocator", "materializationDestinationLocator"),
    ...reference(item, "sourceState", "materializationSourceState"),
    ...optional("direction", item.materializationDirection === undefined ? undefined : internalStandardId(item.materializationDirection as Id) as ModelMaterialization["direction"])
  });
  return {
    materializations: records(graph, "TransitionMaterialization", materialization),
    fallbacks: records(graph, "FallbackTransitionMaterialization", materialization),
    materializationSteps: union(records(graph, "MoveStep", step("move")), records(graph, "ActivationStep", step("activation")), records(graph, "ShortcutStep", step("shortcut"))),
    moveKinds: union<ModelMoveKind>(
      records(graph, "FocusMoveKind", (item) => ({ ...labeled(item), kind: "focus" })),
      records(graph, "MoveKind", (item) => ({ ...labeled(item), kind: "move" }))
    )
  };
}

const buildEffect = (graph: EdGraph): EffectModel => ({
  effects: records(graph, "Effect", (item) => ({ ...labeled(item), produced: refs(item.producedResources), consumed: refs(item.consumedResources) })),
  effectResources: records(graph, "EffectResource", labeled),
  transitionEffects: relationship(graph, "effect")
});

const buildArtifact = (graph: EdGraph): ArtifactModel => ({
  artifacts: records(graph, "Artifact", (item) => ({ ...labeled(item), ...reference(item, "name"), ...reference(item, "sourceTouchpoint"), targetTouchpoints: refs(item.targetTouchpoints) }))
});

const buildEntryBinding = (graph: EdGraph): EntryBindingModel => ({
  entryBindings: records(graph, "EntryBinding", (item) => ({ ...labeled(item), entry: one(item, "entry"), value: text(item, "bindingValue")! }))
});

/** The model of a graph that ED validation has accepted. */
export function buildUjgModel(input: ResolvedUjgDocumentGraph): UjgModel {
  const graph = edGraph(input);
  return Object.freeze({
    documentId: input.root["@id"], specVersion: input.specVersion, nodeSources: input.nodeSources,
    graph: Object.freeze(buildGraph(graph)),
    surface: Object.freeze(buildSurface(graph)),
    condition: Object.freeze(buildCondition(graph)),
    scenario: Object.freeze(buildScenario(graph)),
    l10n: Object.freeze(buildLocalization(graph)),
    observability: Object.freeze(buildObservability(graph)),
    operability: Object.freeze(buildOperability(graph)),
    effect: Object.freeze(buildEffect(graph)),
    artifact: Object.freeze(buildArtifact(graph)),
    entryBinding: Object.freeze(buildEntryBinding(graph))
  });
}
