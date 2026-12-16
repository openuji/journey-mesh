// The typed, resolved form of a validated document graph: one model per specification domain. Beyond the document
// edge no code reads raw JSON-LD: every reference is an IRI into one of these tables, and every set is a sorted array.
import type { GraphModel } from "../graph/model.js";
import type { ArtifactModel } from "../modules/artifact.js";
import type { ConditionModel } from "../modules/condition.js";
import type { Id } from "../modules/core.js";
import type { EffectModel } from "../modules/effect.js";
import type { EntryBindingModel } from "../modules/entry-binding.js";
import type { LocalizationModel } from "../modules/l10n.js";
import type { ObservabilityModel } from "../modules/observability.js";
import type { OperabilityModel } from "../modules/operability.js";
import type { ScenarioModel } from "../modules/scenario.js";
import type { SurfaceModel } from "../surface/model.js";

export type UjgModel = Readonly<{
  documentId: Id;
  specVersion: string;
  /** Source documents of each node, for provenance. */
  nodeSources: Readonly<Record<Id, readonly string[]>>;
  graph: GraphModel;
  surface: SurfaceModel;
  condition: ConditionModel;
  scenario: ScenarioModel;
  l10n: LocalizationModel;
  observability: ObservabilityModel;
  operability: OperabilityModel;
  effect: EffectModel;
  artifact: ArtifactModel;
  entryBinding: EntryBindingModel;
}>;
