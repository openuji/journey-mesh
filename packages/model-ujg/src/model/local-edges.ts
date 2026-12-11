import type { Id, ModelTransition, UjgModel } from "./model.js";

export const crossingDirections = { forward: "operability:forward", backward: "operability:backward" } as const;
export type MaterializationDirection = (typeof crossingDirections)[keyof typeof crossingDirections];
export type Crossing = Readonly<{ direction: keyof typeof crossingDirections; from: Id; to: Id }>;
export type LocalEdge = ModelTransition & Readonly<{ direction?: Crossing["direction"]; collection?: Id }>;

/** The two oriented readings of one AdjacentTransition, including when both ends name the same member State. */
export const crossings = (from: Id, to: Id): readonly Crossing[] => Object.freeze([
  Object.freeze({ direction: "forward", from, to }), Object.freeze({ direction: "backward", from: to, to: from })
]);

/** Local declarations originating at this vertex, triggered by the given child exit or directly at the vertex. */
export function localEdgesAt(model: UjgModel, source: { journey: Id; vertex: Id }, fromExit?: Id): LocalEdge[] {
  if (model.vertices.get(source.vertex)?.journey !== source.journey) return [];
  function from(ids: readonly Id[], collection?: Id): LocalEdge[] {
    return ids.flatMap(id => {
      const edge = model.transitions.get(id)!;
      if (edge.fromExit !== fromExit) return [];
      const oriented = edge.kind === "adjacent" ? edge.crossings : [edge];
      return oriented.filter(item => item.from === source.vertex).map(item => ({ ...edge, ...item, collection }));
    });
  }
  const member = [...model.stateCollections.values()].find(item => item.member === source.vertex);
  return [...from(model.journeys.get(source.journey)!.transitions), ...(member ? from(member.memberTransitions, member.id) : [])];
}
