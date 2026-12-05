import { compileEdJourneyPlan } from "../../compile.js";
import type { UjgVersionCompiler } from "../../document.js";
import { buildUjgModel } from "../../model/build.js";
import { toEdJourneyMap } from "../../projections/journey-map.js";
import { declareEdMaterializations } from "./materializations.js";
import { parseEdDocument, specVersion } from "./vocabulary.js";
import { validateEdGraph } from "./validation.js";

/** The editor's-draft binding. */
export const edCompiler: UjgVersionCompiler = Object.freeze({
  version: specVersion, parse: parseEdDocument, validate: validateEdGraph,
  compile: compileEdJourneyPlan,
  view: (graph) => toEdJourneyMap(buildUjgModel(graph)),
  declareMaterializations: declareEdMaterializations
});
