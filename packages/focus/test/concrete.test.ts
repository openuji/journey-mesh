import assert from "node:assert/strict";
import test from "node:test";

import { loadUjgDocumentGraph } from "@journey-mesh/model-ujg";
import type { OpenRef } from "@journey-mesh/model-ujg/extension";
import { replay } from "../../model-ujg/src/planner/replay.js";
import { createKernel } from "../../model-ujg/src/planner/kernel.js";
import { buildUjgModel } from "../../model-ujg/src/versions/ed/build.js";
import { concreteFiles, fileRepresentation } from "../../model-ujg/test/support/concrete.js";
import { findPath, searchKey } from "../src/search.js";
import { focusInvocationsResolver } from "../src/invocations.js";

const session = { personaId: "urn:persona", touchpointId: "urn:touchpoint" };

test("Focus search reaches distinct concrete configurations without authored materializations", async () => {
  const model = buildUjgModel(await loadUjgDocumentGraph(concreteFiles));
  const kernel = createKernel(model, fileRepresentation());
  const start = kernel.open({ entry: "urn:e:app" });
  const b = kernel.candidates(start).find((candidate) => candidate.targetMember?.key === "b")!;
  const next = kernel.apply(start, b);
  assert.notEqual(searchKey(start, false), searchKey(next, false));
  const result = findPath({ model, kernel }, { open: { entry: "urn:e:app" }, session, opened: start },
    (move) => move.candidate.targetMember?.key === "c", { maxDepth: 10, maxConfigurations: 512 });
  assert.ok("found" in result);
  const moved = result.found.filter((step) => "move" in step);
  assert.deepEqual(moved.map((step) => "move" in step ? step.move.targetMember?.key : undefined), ["b", "c"]);
  // Replay judges the path by the Graph; a member it cannot yet execute is for lowering to refuse (see model-ujg's representation test).
  const replayed = replay(model, { name: "focus" }, [{ name: "c", steps: result.found }], kernel);
  assert.deepEqual([replayed.moves.length, replayed.executionProblems], [2, []]);
});

test("every invocation target is searched from the one configuration the resolver opened", async () => {
  const original = buildUjgModel(await loadUjgDocumentGraph(concreteFiles));
  const model = { ...original, entryBinding: { entryBindings: new Map([["urn:binding", { id: "urn:binding", entry: "urn:e:app", value: "app" }]]) } };
  const kernel = createKernel(model, fileRepresentation());
  let openings = 0;
  const counted = { ...kernel, open: (open: OpenRef) => { openings++; return kernel.open(open); } };
  assert.ok(focusInvocationsResolver.resolve({ model, kernel: counted, selection: "urn:j:app" }).length > 1);
  assert.equal(openings, 1);
});

test("Focus invocation targets distinguish scoped source members and selected entries, and all witnesses replay", async () => {
  const original = buildUjgModel(await loadUjgDocumentGraph(concreteFiles));
  const model = { ...original, entryBinding: { entryBindings: new Map([["urn:binding", { id: "urn:binding", entry: "urn:e:app", value: "app" }]]) } };
  const kernel = createKernel(model, fileRepresentation());
  const proposals = focusInvocationsResolver.resolve({ model, kernel, selection: "urn:j:app" });
  const result = replay(model, focusInvocationsResolver, proposals, kernel);
  const returns = result.moves.filter((move) => move.invocationReturn).map((move) => move.invocationReturn!);
  for (const file of ["a", "b", "c"]) for (const exit of ["urn:x:submitted", "urn:x:cancelled"]) {
    assert.ok(returns.some((returned) => returned.position?.scope.at(-2)?.member?.key === file && returned.position.member === "rename" && returned.selectedEntry === `urn:e:edit-${file}` && returned.exit === exit));
  }
  assert.equal(new Set(proposals.map((proposal) => proposal.name)).size, proposals.length);
});
