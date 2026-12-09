import { isMap, parseDocument } from "yaml";

import { UjgCompileError } from "./document.js";

/**
 * The JSON value of a UJG document's text. YAML-LD is the primary form; JSON-LD text, which starts with `{` or `[`,
 * is read as JSON. YAML-LD is limited to what JSON can express: the core schema, one document, no aliases or tags.
 */
export function readUjgText(source: string, location?: URL): unknown {
  const where = location ? ` at ${location.href}` : "";
  if (/^\s*[[{]/.test(source)) return readJson(source, where);
  const document = parseDocument(source, { schema: "core", uniqueKeys: true, prettyErrors: false });
  const problem = document.errors[0] ?? document.warnings[0];
  if (problem) throw new UjgCompileError("invalid-document", `Invalid YAML-LD${where}: ${problem.message}`, { cause: problem });
  if (!isMap(document.contents)) throw new UjgCompileError("invalid-document", `Invalid JSON or YAML-LD${where}: a document is a JSON object or a YAML mapping`);
  try { return document.toJS({ maxAliasCount: 0 }); }
  catch (error) { throw new UjgCompileError("invalid-document", `Invalid YAML-LD${where}: ${String(error)}`, { cause: error }); }
}

function readJson(source: string, where: string): unknown {
  try { return JSON.parse(source); }
  catch (error) { throw new UjgCompileError("invalid-document", `Invalid JSON${where}: ${String(error)}`, { cause: error }); }
}
