// The journey map the vendored journey-path renderer draws, projected from the model with the field names that
// renderer reads. The projection is lossy and presentational; it is not the canonical reading of a document:
// - A Scenario that directly contains Steps is drawn as a phase, its Steps as steps. Phase order is first appearance
//   when the root Scenarios are expanded in IRI order, which has no meaning outside this view.
// - A root Journey is drawn inside a presentational CompositeState keyed by the Journey's IRI.
// - The renderer draws one child per CompositeState. A CompositeState with several children is drawn as a plain
//   State with its label; its co-present children are not drawn.
// - CompositionTransitions and other entry transitions are not drawn: the renderer has no edge for them, and drawing
//   one as a local edge would misstate it.
import { unsupported } from "../errors.js";
import type { ModelTransition } from "../graph/model.js";
import type { UjgModel } from "../model/model.js";
import type { Id } from "../modules/core.js";

export type JourneyMapDocument = {
  touchpoints?: Record<string, Fields>;
  users?: Record<string, Fields>;
  artifacts?: Record<string, Fields>;
  effects?: Record<string, Fields>;
  locales?: Record<string, Fields>;
  messageMeta?: Record<string, Fields>;
  messages?: Record<string, Fields>;
  phases?: Record<string, Fields>;
  steps?: Record<string, Fields>;
  journeyEntryIndex?: Fields & { id: string };
  states: Record<string, MapState>;
};
export type Fields = Record<string, unknown>;
export type MapJourney = {
  id: string; label?: string; defaultEntryRef?: string;
  entries: Record<string, Fields>; exits?: Record<string, Fields>;
  states: Record<string, MapState>; transitions?: Fields[];
};
export type MapState = { type: "CompositeState"; label?: string; subjourney: MapJourney } | { label?: string; surface?: Readonly<{ id: string; label?: string }> };

const label = (item: Readonly<{ label?: string }>) => item.label === undefined ? {} : { label: item.label };
const defined = (fields: Record<string, unknown>): Fields => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && !(Array.isArray(value) && !value.length)));
const keyed = <T>(table: ReadonlyMap<Id, T>, fields: (item: T) => Fields) => table.size ? Object.fromEntries([...table].sort(([left], [right]) => left < right ? -1 : 1).map(([id, item]) => [id, fields(item)])) : undefined;

export function toEdJourneyMap(model: UjgModel): JourneyMapDocument {
  const surfaces = surfaceIndex(model);
  const active = new Set<Id>();

  const state = (id: Id): MapState => {
    const vertex = model.graph.vertices.get(id)!;
    if (vertex.kind === "composite" && vertex.subjourneys.length === 1) return { type: "CompositeState", ...label(vertex), subjourney: journey(vertex.subjourneys[0]) };
    return { ...label(vertex), ...(vertex.kind === "state" && surfaces.has(id) ? { surface: surfaces.get(id)! } : {}) };
  };

  const journey = (id: Id): MapJourney => {
    if (active.has(id)) unsupported(`Map projection cannot expand recursive Journey ${id}`);
    active.add(id);
    const item = model.graph.journeys.get(id)!;
    const transitions = item.transitions.map((edge) => transition(model, model.graph.transitions.get(edge)!, surfaces));
    const result: MapJourney = {
      id, ...label(item), ...(item.defaultEntry ? { defaultEntryRef: item.defaultEntry } : {}),
      entries: Object.fromEntries(item.entries.map((entry) => [entry, { ...label(model.graph.entries.get(entry)!), stateRef: model.graph.entries.get(entry)!.state }])),
      states: Object.fromEntries(item.states.map((vertex) => [vertex, state(vertex)])),
      ...(item.exits.length ? { exits: Object.fromEntries(item.exits.map((exit) => [exit, label(model.graph.vertices.get(exit)!)])) } : {}),
      ...(transitions.length ? { transitions } : {})
    };
    active.delete(id);
    return result;
  };

  const children = new Set([...model.graph.vertices.values()].flatMap((vertex) => vertex.kind === "composite" ? vertex.subjourneys : []));
  const roots: [Id, MapState][] = [
    ...[...model.graph.vertices.values()].filter((vertex) => vertex.kind === "composite" && vertex.journey === undefined).map((vertex): [Id, MapState] => [vertex.id, state(vertex.id)]),
    ...[...model.graph.journeys.values()].filter((item) => !children.has(item.id)).map((item): [Id, MapState] => [item.id, { type: "CompositeState", ...label(item), subjourney: journey(item.id) }])
  ];
  const [index] = [...model.graph.entryIndexes.values()];
  return defined({
    states: Object.fromEntries(roots.sort(([left], [right]) => left < right ? -1 : 1)),
    ...(index ? { journeyEntryIndex: { id: index.id, ...label(index), entryRefs: index.entries } } : {}),
    touchpoints: keyed(model.surface.touchpoints, (item) => defined({ ...label(item), journeyRefs: item.journeys, channel: item.channel })),
    users: keyed(model.surface.personas, (item) => defined({ ...label(item), touchpointRefs: item.touchpoints })),
    artifacts: keyed(model.artifact.artifacts, (item) => defined({ ...label(item), nameRef: item.name, sourceTouchpointRef: item.sourceTouchpoint, targetTouchpointRefs: item.targetTouchpoints })),
    effects: keyed(model.effect.effects, (item) => defined({ ...label(item), producedRefs: item.produced, consumedRefs: item.consumed })),
    locales: keyed(model.l10n.locales, (item) => defined({ ...label(item), localeCode: item.code })),
    messageMeta: keyed(model.l10n.messageMetas, (item) => defined({ ...label(item), defaultLocaleRef: item.defaultLocale })),
    messages: keyed(model.l10n.messages, (item) => defined({ ...label(item), messageMetaRef: item.meta, localeRef: item.locale, value: item.value })),
    ...phasesAndSteps(model)
  }) as JourneyMapDocument;
}

function surfaceIndex(model: UjgModel): ReadonlyMap<Id, Readonly<{ id: Id; label?: string }>> {
  const targets = [...model.surface.surfaces.values()].map((surface) => surface.graphNode);
  if (new Set(targets).size !== targets.length) unsupported("Map projection requires one Surface per Graph node");
  return new Map([...model.surface.surfaces.values()].map((surface) => [surface.graphNode, { id: surface.id, ...label(surface) }]));
}

function transition(model: UjgModel, edge: ModelTransition, surfaces: ReadonlyMap<Id, Readonly<{ id: Id; label?: string }>>): Fields {
  const surface = edge.command === undefined ? undefined : surfaces.get(edge.command);
  return defined({
    id: edge.id, ...label(edge), ...(edge.kind === "adjacent" ? { type: "AdjacentTransition" } : {}), from: edge.from, to: edge.to,
    commandRef: edge.command, effectRef: model.effect.transitionEffects.get(edge.id), fromExitRef: edge.fromExit, toEntryRef: edge.toEntry, conditionRef: model.condition.guards.get(edge.id), surface
  });
}

/** Scenarios that directly contain CompositeState Steps, as phases, in first appearance from the root Scenarios. */
function phasesAndSteps(model: UjgModel): Pick<JourneyMapDocument, "phases" | "steps"> {
  const referenced = new Set([...model.scenario.steps.values()].filter((step) => step.subjectKind === "scenario").map((step) => step.subject));
  const order: Id[] = [];
  const visit = (scenario: Id): void => {
    for (const id of model.scenario.scenarios.get(scenario)!.steps) {
      const step = model.scenario.steps.get(id)!;
      if (step.subjectKind === "scenario") visit(step.subject);
      else if (!order.includes(scenario)) order.push(scenario);
    }
  };
  for (const root of [...model.scenario.scenarios.keys()].filter((id) => !referenced.has(id)).sort()) visit(root);
  if (!order.length) return {};
  const steps = order.flatMap((scenario) => model.scenario.scenarios.get(scenario)!.steps.map((id, position) => [id, position] as const))
    .filter(([id]) => model.scenario.steps.get(id)!.subjectKind === "composite");
  return {
    phases: Object.fromEntries(order.map((scenario, position) => [scenario, { ...label(model.scenario.scenarios.get(scenario)!), order: position }])),
    steps: Object.fromEntries(steps.map(([id, position]) => {
      const step = model.scenario.steps.get(id)!;
      return [id, { ...label(step), phaseRef: step.scenario, compositeStateRef: step.subject, order: position }];
    }))
  };
}
