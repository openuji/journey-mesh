// The Surface domain: what Graph nodes look like to a user, and who reaches which Journeys through what.
import type { Id, Ids, Labeled, Table } from "../modules/core.js";

export type ModelPersona = Labeled & Readonly<{ touchpoints: Ids }>;
export type ModelTouchpoint = Labeled & Readonly<{ journeys: Ids; channel?: string }>;
export type ModelSurface = Labeled & Readonly<{ graphNode: Id }>;

export type SurfaceModel = Readonly<{
  personas: Table<ModelPersona>;
  touchpoints: Table<ModelTouchpoint>;
  surfaces: Table<ModelSurface>;
}>;

/** The Surfaces that present each Graph node. */
export function surfacesByNode({ surfaces }: SurfaceModel): Table<readonly ModelSurface[]> {
  const presented = new Map<Id, ModelSurface[]>();
  for (const surface of surfaces.values()) presented.set(surface.graphNode, [...presented.get(surface.graphNode) ?? [], surface]);
  return presented;
}
