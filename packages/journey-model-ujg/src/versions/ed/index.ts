import { compileEdJourneyPlan } from "../../compile.js";
import { unsupported, type UjgVersionCompiler } from "../../document.js";
import { parseEdDocument, specVersion } from "./vocabulary.js";
import { validateEdGraph } from "./validation.js";

/** The editor's-draft binding. Journey map projection follows in a later stage. */
export const edCompiler: UjgVersionCompiler = Object.freeze({
  version: specVersion, parse: parseEdDocument, validate: validateEdGraph,
  compile: compileEdJourneyPlan,
  view: () => unsupported("ED journey map projection is not implemented")
});
