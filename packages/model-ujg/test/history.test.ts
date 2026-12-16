// What a resolution records of what it did, and where one that lacks information stops. Nothing here opens a browser;
// each representation is what a caller could supply.
import assert from "node:assert/strict";
import test from "node:test";

import { compileEdJourneyPlan, resolveEdJourneyPath } from "../src/compile.js";
import { loadUjgDocumentGraph } from "../src/imports.js";
import type { Instruction } from "../src/instruction.js";
import { concreteFiles, memberOptions } from "./support/concrete.js";
import { resolveRename, withFiles, withMenu, withSelection } from "./support/renaming.js";

const complete = resolveRename(withSelection(withMenu(withFiles()))).result;

test("every record keeps the lifecycle of its movement: what it entered, retained and removed, and the invocation it returned from", () => {
  const records = complete.history.filter((record) => record.lifecycle);
  assert.deepEqual(records.map((record) => (record.instruction as Extract<Instruction, { kind: "transition" }>).transition),
    ["urn:t:select", "urn:t:open-options", "urn:t:option-border", "urn:t:option-border", "urn:t:rename", "urn:t:submit"]);
  assert.ok(records.every((record) => record.lifecycle!.entered.length + record.lifecycle!.retained.length > 0));
  const returned = records.filter((record) => record.lifecycle!.invocationReturn);
  assert.deepEqual(returned.map((record) => (record.instruction as Extract<Instruction, { kind: "transition" }>).transition), ["urn:t:submit"]);
  // The invocation's source is suspended, and what the invoked Journey took with it goes when it returns.
  assert.ok(returned[0]!.lifecycle!.removed.length > 0);
  assert.ok(records.find((record) => (record.instruction as { transition?: string }).transition === "urn:t:rename")!.lifecycle!.retained.length > 0);
  for (const record of complete.history.filter((item) => item.observed)) assert.ok(record.observed!.checkpoint >= 0);
});

const graph = await loadUjgDocumentGraph(concreteFiles);
const asked = { resolver: { use: "scenario", options: memberOptions } };

test("resolving a path returns where it stopped, and compiling a plan refuses to stop anywhere", () => {
  const path = resolveEdJourneyPath(graph, { ...asked, representation: {} });
  assert.deepEqual([path.frontier?.kind, path.frontier?.kind === "arrival" && path.frontier.collection], ["arrival", "urn:collection:files"]);
  assert.deepEqual([path.steps.length, path.history.length], [0, 0], "what waits for its member is neither executed nor recorded");
  assert.throws(() => compileEdJourneyPlan(graph, { ...asked, representation: {} }), /^.*The path needs concrete information from the application at urn:collection:files in urn:j:app \/ urn:j:files$/);
});
