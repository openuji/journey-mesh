// Documents for construction and validation tests: small ones written inline, the vendored specification examples and
// edits of both, and the checks that a document builds a model or is refused for a stated reason.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import type { UjgDocument } from "../../src/document.js";
import { UjgCompileError } from "../../src/errors.js";
import { loadUjgDocumentGraph } from "../../src/imports.js";
import type { Table } from "../../src/modules/core.js";
import { readUjgText } from "../../src/text.js";
import { buildUjgModel } from "../../src/versions/ed/build.js";
import { edContext, edFixture, type EdFixture } from "../ed-fixtures.js";

type Json = Record<string, unknown>;

/** The vendored specification examples, byte copies of the pinned source. */
export const spec = new URL("../fixtures/ed/spec/", import.meta.url);
export const specDocument = async (name: string) => readUjgText(await readFile(new URL(name, spec), "utf8")) as EdFixture;

/** A document with `nodes`, declaring Core and the contexts of the other `modules` it uses. */
export const documentOf = (modules: readonly string[], ...nodes: Json[]): EdFixture =>
  ({ "@context": ["core", ...modules].map(edContext), id: "urn:document", type: "UJGDocument", nodes });

/** The smallest Graph other domains refer to: one Journey, with `urn:go` from `urn:start` to `urn:done` as `declared`. */
export const startToDone = (declared: Json = {}): Json[] => [
  {
    id: "urn:journey", type: "Journey", entries: [{ id: "urn:entry", type: "JourneyEntry", state: "urn:start" }],
    states: [{ id: "urn:start", type: "State" }, { id: "urn:done", type: "State" }], transitions: ["urn:go"]
  },
  { id: "urn:go", type: "Transition", from: "urn:start", to: "urn:done", ...declared }
];

export const load = (document: unknown) => loadUjgDocumentGraph(structuredClone(document) as UjgDocument);
export const modelOf = async (document: unknown) => buildUjgModel(await load(document));
export const recordsOf = <T>(table: Table<T>): T[] => [...table.values()];

export const fails = (document: unknown, code: UjgCompileError["code"], message: RegExp) =>
  assert.rejects(load(document), (error: unknown) => error instanceof UjgCompileError && error.code === code && message.test(error.message));
export const invalid = (document: unknown, message: RegExp) => fails(document, "invalid-document", message);
export const unsupportedFeature = (document: unknown, message: RegExp) => fails(document, "unsupported-feature", message);

/** A specification example with one change. */
export async function edit(name: string, change: (document: EdFixture) => void): Promise<EdFixture> {
  const document = await specDocument(name);
  change(document);
  return document;
}
/** The valid document of `edFixture` with one change. */
export function fixture(change: (document: EdFixture) => void): EdFixture {
  const document = edFixture();
  change(document);
  return document;
}
