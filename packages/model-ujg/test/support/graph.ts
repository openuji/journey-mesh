// Graph data written by hand: the literal form of a GraphModel, without any document, and short ways to walk it.
import type { CandidateIdentity, GraphCandidate } from "../../src/graph/candidates.js";
import type { ConcreteStructure } from "../../src/graph/concrete.js";
import { journeyOccurrence, type Configuration, type JourneyOccurrence } from "../../src/graph/configuration.js";
import { evaluate, perform } from "../../src/graph/kernel.js";
import type { GraphModel, ModelEntryTransition, ModelTransition, ModelVertex } from "../../src/graph/model.js";
import { stayOf } from "../../src/graph/position.js";
import { openConfiguration } from "../../src/graph/scope.js";
import { byId } from "./records.js";

type Named<T> = Readonly<Record<string, T>>;
type Edge = Pick<ModelTransition, "from" | "to"> & Partial<ModelTransition>;
type EntryEdge = Omit<ModelEntryTransition, "id" | "sources">;

export type JourneySource = Readonly<{
  /** The State of each entry. */
  entries: Named<string>;
  defaultEntry?: string;
  /** Each State, with the entry transitions it offers. */
  states?: Named<Named<EntryEdge>>;
  /** The child Journeys of each CompositeState. */
  composites?: Named<readonly string[]>;
  exits?: readonly string[];
  /** The local edges, each a Transition unless it says otherwise. */
  transitions?: Named<Edge>;
}>;

type Unowned = Readonly<{
  /** CompositeStates no Journey owns. */
  composites?: Named<readonly string[]>;
  collections?: Named<Readonly<{ member: string; memberTransitions: Named<Edge> }>>;
  selectors?: Named<readonly string[]>;
}>;

const table = <T extends object>(entries: readonly (readonly [string, T])[]) => byId(...entries.map(([id, record]) => ({ id, ...record })));
const edges = (transitions: Named<Edge>) => Object.entries(transitions).map(([id, edge]) => [id, { kind: "transition" as const, ...edge }] as const);
const composite = (subjourneys: readonly string[]) => ({ kind: "composite" as const, subjourneys });

export function graphOf(sources: Named<JourneySource>, { composites = {}, collections = {}, selectors = {} }: Unowned = {}): GraphModel {
  const journeys = Object.entries(sources);
  const offered = journeys.flatMap(([, { states = {} }]) => Object.entries(states).flatMap(([state, transitions]) => Object.entries(transitions).map(([id, edge]) => ({ id, edge, state }))));
  const vertices: (readonly [string, Omit<ModelVertex, "id">])[] = journeys.flatMap(([journey, { states = {}, composites: own = {}, exits = [] }]) => [
    ...Object.entries(states).map(([id, transitions]) => [id, { journey, kind: "state", toEntryTransitions: Object.keys(transitions) }] as const),
    ...Object.entries(own).map(([id, children]) => [id, { journey, ...composite(children) }] as const),
    ...exits.map((id) => [id, { journey, kind: "exit" }] as const)
  ]);
  return {
    journeys: table(journeys.map(([id, { entries, defaultEntry, states = {}, composites: own = {}, exits = [], transitions = {} }]) => [id, {
      entries: Object.keys(entries), ...(defaultEntry === undefined ? {} : { defaultEntry }), states: [...Object.keys(states), ...Object.keys(own)], transitions: Object.keys(transitions), exits
    }])),
    entries: table(journeys.flatMap(([journey, { entries }]) => Object.entries(entries).map(([id, state]) => [id, { journey, state }] as const))),
    vertices: table([...vertices, ...Object.entries(composites).map(([id, children]) => [id, composite(children)] as const)]) as GraphModel["vertices"],
    transitions: table([...journeys.flatMap(([, { transitions = {} }]) => edges(transitions)), ...Object.values(collections).flatMap(({ memberTransitions }) => edges(memberTransitions))]),
    entryTransitions: table(offered.map(({ id, edge }) => [id, { ...edge, sources: offered.filter((item) => item.id === id).map((item) => item.state) }] as const)),
    stateCollections: table(Object.entries(collections).map(([id, { member, memberTransitions }]) => [id, { member, memberTransitions: Object.keys(memberTransitions) }])),
    commands: new Map(),
    entryIndexes: new Map(),
    entrySelectors: table(Object.entries(selectors).map(([id, candidateJourneys]) => [id, { candidateJourneys }]))
  };
}

/** The one candidate of `edge` a configuration offers. */
export function offeredIn(model: GraphModel, configuration: Configuration, edge: string, structure?: ConcreteStructure): GraphCandidate {
  const found = evaluate(model, configuration, structure).offered.filter((item) => item.edge === edge);
  if (found.length !== 1) throw new Error(`${edge} is offered ${found.length} times`);
  return found[0]!;
}

/** A reference written by hand, taken from where `source` stands in `configuration`; nothing says it is offered there. */
export const refAt = (configuration: Configuration, source: string, stated: Omit<CandidateIdentity, "source" | "from">): CandidateIdentity =>
  ({ ...stated, source, from: stayOf(configuration, journeyOccurrence(configuration, source)) });

/** Takes each edge in turn. */
export const taking = (model: GraphModel, start: Configuration, ...path: readonly string[]) =>
  path.reduce((configuration, edge) => perform(evaluate(model, configuration), offeredIn(model, configuration, edge)), start);

/** The configuration reached from `entry` by taking each edge in turn. */
export const reaching = (model: GraphModel, entry: string, ...path: readonly string[]) => taking(model, openConfiguration(model, { entry }), ...path);

export const named = (candidates: readonly GraphCandidate[]) => candidates.map((item) => item.edge);

/** Where every Journey is, in the order the occurrences were allocated. */
export const standing = (configuration: Configuration) =>
  [...configuration.journeys.values()].map((item) => `${item.journey} at ${item.vertex}${item.status === "exited" ? ", exited" : ""}`).sort();

export function occurrenceIn(configuration: Configuration, journey: string): JourneyOccurrence {
  const found = [...configuration.journeys.values()].filter((item) => item.journey === journey);
  if (found.length !== 1) throw new Error(`${journey} has ${found.length} occurrences`);
  return found[0]!;
}

/** What the last `edge` did to every Journey occurrence that was there before it. */
export const outcome = (before: Configuration, after: Configuration) => Object.fromEntries([...before.journeys.values()].map((item) => {
  const now = after.journeys.get(item.id);
  if (!now) return [item.journey, "gone"];
  return [item.journey, now.vertexOccurrence === item.vertexOccurrence ? "kept" : "entered a vertex"];
}));
