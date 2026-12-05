import { unsupported, type UjgVersionCompiler } from "../../document.js";
import { parseEdDocument, specVersion } from "./vocabulary.js";
import { validateEdGraph } from "./validation.js";

/** The editor's-draft binding. It parses and validates documents; compilation and projection follow in later stages. */
export const edCompiler: UjgVersionCompiler = Object.freeze({
  version: specVersion, parse: parseEdDocument, validate: validateEdGraph,
  compile: () => unsupported("ED compilation is not implemented"),
  view: () => unsupported("ED journey map projection is not implemented")
});
