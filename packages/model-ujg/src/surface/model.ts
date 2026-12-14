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
