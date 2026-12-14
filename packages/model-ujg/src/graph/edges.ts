// The one interpretation of a declared edge: which Journey or State offers it, where it leads in the direction it is
// taken, and what it continues from. Discovery, authorization, footprints and invocation completion all read it here.
import type { Id } from "../modules/core.js";
import type { GraphModel, ModelEntryTransition, ModelTransition } from "./model.js";

export type Direction = "forward" | "backward";

/** A local edge as it is taken out of a vertex. */
export type Crossing = Readonly<{
  edge: ModelTransition;
  to: Id;
  /** An adjacency is taken from either side; a Transition has no direction to state. */
  direction?: Direction;
  /** The StateCollection whose members the edge connects, when it is a member transition. */
  collection?: Id;
}>;

function crossing(edge: ModelTransition, vertex: Id): readonly Crossing[] {
  if (edge.kind === "transition") return edge.from === vertex ? [{ edge, to: edge.to }] : [];
  return [
    ...(edge.from === vertex ? [{ edge, to: edge.to, direction: "forward" } as const] : []),
    ...(edge.to === vertex ? [{ edge, to: edge.from, direction: "backward" } as const] : [])
  ];
}

/**
 * Every way out of `vertex` inside its Journey: the local edges the Journey lists and the member transitions of a
 * StateCollection whose member `vertex` is. An edge with `fromExit` is one only once a child has reached that exit.
 */
export function crossingsFrom(model: GraphModel, journey: Id, vertex: Id): readonly Crossing[] {
  const listed = model.journeys.get(journey)!.transitions.flatMap((id) => crossing(model.transitions.get(id)!, vertex));
  const members = [...model.stateCollections.values()].filter((collection) => collection.member === vertex)
    .flatMap((collection) => collection.memberTransitions.flatMap((id) => crossing(model.transitions.get(id)!, vertex).map((item) => ({ ...item, collection: collection.id }))));
  return [...listed, ...members];
}

/** The Transitions of `journey` that continue from its CompositeState `composite` once a child reaches `exit`. */
export const exitContinuations = (model: GraphModel, journey: Id, composite: Id, exit: Id): readonly ModelTransition[] =>
  crossingsFrom(model, journey, composite).map(({ edge }) => edge).filter((edge) => edge.fromExit === exit);

/** The Transitions by which `journey` reaches one of its own JourneyExits. */
export function exitTransitions(model: GraphModel, journey: Id): readonly ModelTransition[] {
  const { transitions, exits } = model.journeys.get(journey)!;
  return transitions.map((id) => model.transitions.get(id)!).filter((edge) => exits.includes(edge.to));
}

/** The entry transitions a State offers; any other vertex offers none. */
export function entryTransitionsFrom(model: GraphModel, vertex: Id): readonly ModelEntryTransition[] {
  const state = model.vertices.get(vertex);
  return state?.kind === "state" ? state.toEntryTransitions.map((id) => model.entryTransitions.get(id)!) : [];
}
