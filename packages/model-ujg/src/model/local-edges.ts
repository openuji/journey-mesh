import type { Id, ModelTransition, UjgModel } from "./model.js";

export const crossingDirections = { forward: "operability:forward", backward: "operability:backward" } as const;
export type MaterializationDirection = (typeof crossingDirections)[keyof typeof crossingDirections];
export type Crossing = Readonly<{ direction: keyof typeof crossingDirections; from: Id; to: Id }>;
export type LocalEdge = Readonly<{ declaration: ModelTransition; from: Id; to: Id; direction?: Crossing["direction"]; collection?: Id }>;

/** The two oriented readings of one AdjacentTransition, including when both ends name the same member State. */
export const crossings = (from: Id, to: Id): readonly Crossing[] => Object.freeze([
  Object.freeze({ direction: "forward", from, to }), Object.freeze({ direction: "backward", from: to, to: from })
]);

function appendEdges(
  edges: LocalEdge[], model: UjgModel, vertex: Id, ids: readonly Id[], fromExit?: Id, collection?: Id
) {
  for (const id of ids) {
    const declaration = model.transitions.get(id)!;
    if (declaration.fromExit !== fromExit) continue;
    if (declaration.kind === "adjacent") {
      for (const crossing of declaration.crossings) {
        if (crossing.from === vertex) edges.push({ declaration, from: vertex, to: crossing.to, direction: crossing.direction, collection });
      }
    } else if (declaration.from === vertex) {
      edges.push({ declaration, from: vertex, to: declaration.to, collection });
    }
  }
}

/** Local declarations originating at this vertex, triggered by the given child exit or directly at the vertex. */
export function localEdgesAt(model: UjgModel, source: { journey: Id; vertex: Id }, fromExit?: Id): LocalEdge[] {
  const edges: LocalEdge[] = [];
  if (model.vertices.get(source.vertex)?.journey !== source.journey) return edges;
  appendEdges(edges, model, source.vertex, model.journeys.get(source.journey)!.transitions, fromExit);
  for (const item of model.stateCollections.values()) {
    if (item.member !== source.vertex) continue;
    appendEdges(edges, model, source.vertex, item.memberTransitions, fromExit, item.id);
    break;
  }
  return edges;
}
