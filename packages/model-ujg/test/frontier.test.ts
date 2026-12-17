// What a resolution lacks over what was supplied: when information is missing it names it, and what recognition says is
// otherwise enough to go on with or to fail on. Nothing here opens a browser or acquires anything.
import assert from "node:assert/strict";
import test from "node:test";

import { compileEdJourneyPlan, resolveEdJourneyPath } from "../src/compile.js";
import { loadUjgDocumentGraph } from "../src/imports.js";
import type { RepresentationInput } from "../src/representation.js";
import { buildUjgModel } from "../src/versions/ed/build.js";
import { concreteFiles, fileRepresentation, memberOptions } from "./support/concrete.js";
import { resolveSupplied } from "./support/experience.js";
import { optionsScope, resolveRename, withFiles, withMenu } from "./support/renaming.js";

test("information for another collection or another member is not taken for what is lacked", () => {
  const unrelated = withFiles(["report", "notes"]);
  const elsewhere = { ...unrelated, recognition: [...unrelated.recognition!, { collection: "urn:collection:options", scope: optionsScope("report"), complete: true, members: [{ key: "Open", matches: {} }] }] };
  assert.deepEqual(resolveRename(elsewhere).frontier, resolveRename(unrelated).frontier);
  // The menu of `report` identifies nothing of the menu of the file that is opened.
  const lacked = resolveRename(withMenu(withFiles(), "report")).frontier;
  assert.deepEqual([lacked?.kind, lacked?.kind === "arrival" && lacked.scope.map(({ member }) => member?.key)], ["arrival", [undefined, "notes", undefined, undefined]]);
});

// What recognition says of a requirement is a different thing in each case, and only the first leaves it lacking.
const graph = await loadUjgDocumentGraph(concreteFiles);
const files = buildUjgModel(graph);
const resolveFiles = (representation: RepresentationInput) => resolveSupplied(files, representation, memberOptions);
const recognizing = (change: (members: readonly { key: string; matches: Readonly<Record<string, boolean>> }[]) => unknown, complete = true): RepresentationInput => {
  const supplied = fileRepresentation();
  return { ...supplied, recognition: supplied.recognition!.map((item) => item.collection === "urn:collection:files" ? { ...item, complete, members: change(item.members) as typeof item.members } : item) };
};

test("what recognition says of a requirement decides whether the resolution lacks information or has what it needs", () => {
  const { structure } = fileRepresentation();
  // Not recognized at all: the information is missing, which says nothing of the members.
  assert.equal(resolveFiles({ structure }).frontier?.kind, "objective");
  // Recognized: the resolution goes on, and it reaches the member the fixture asks for.
  const recognized = resolveFiles(fileRepresentation());
  assert.equal(recognized.frontier, undefined);
  assert.ok(recognized.moves.some((move) => move.edge === "urn:t:submit"));
});

test("incomplete recognition, an empty collection, no qualifying member and several are failures that never claim more than was recognized", () => {
  assert.throws(() => resolveFiles(recognizing((members) => members, false)), /Unresolved member requirement urn:collection:files: incomplete recognition establishes neither the absence nor the uniqueness/);
  assert.throws(() => resolveFiles(recognizing(() => [])), /Unresolved member requirement urn:collection:files: no established qualifying member in the current scope; the collection is recognized empty, so the expected fixture member is absent/);
  assert.throws(() => resolveFiles(recognizing((members) => members.map((member) => ({ ...member, matches: {} })))), /no established qualifying member in the current scope; none of 3 recognized members qualifies, so the expected fixture member is absent/);
  assert.throws(() => resolveFiles(recognizing((members) => members.map((member) => ({ ...member, matches: { "urn:fixture:locator:file-b": true } })))), /Ambiguous member requirement urn:collection:files: 3 qualifying members/);
});

test("resolving a path returns where it stopped, and compiling a plan refuses to stop anywhere", () => {
  const asked = { resolver: { use: "scenario", options: memberOptions }, representation: {} };
  const path = resolveEdJourneyPath(graph, asked);
  assert.deepEqual([path.frontier?.kind, path.frontier?.kind === "arrival" && path.frontier.collection], ["arrival", "urn:collection:files"]);
  assert.equal(path.steps.length, 0, "what waits for its member is not executed");
  assert.throws(() => compileEdJourneyPlan(graph, asked), /^.*The path needs concrete information from the application at urn:collection:files in urn:j:app \/ urn:j:files$/);
});
