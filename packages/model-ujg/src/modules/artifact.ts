// The Artifact domain: EffectResources that pass between Touchpoints.
import type { Id, Ids, Labeled, Table } from "./core.js";

export type ModelArtifact = Labeled & Readonly<{ name?: Id; sourceTouchpoint?: Id; targetTouchpoints: Ids }>;

export type ArtifactModel = Readonly<{ artifacts: Table<ModelArtifact> }>;
