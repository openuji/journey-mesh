import assert from "node:assert/strict";
import test from "node:test";

import { createKernel } from "../src/planner/kernel.js";
import { graphOf } from "./support/graph.js";
import { modelWith } from "./support/model.js";

test("a valid Command-backed Transition leaving a CompositeState is unsupported during planning", () => {
  const graph = graphOf({
    app: { entries: { start: "frame" }, composites: { frame: ["body"] }, states: { done: {} }, transitions: { leave: { from: "frame", to: "done", command: "save" } } },
    body: { entries: { body: "form" }, states: { form: {} } }
  });
  const kernel = createKernel(modelWith({ graph }));
  const [candidate] = kernel.candidates(kernel.open({ entry: "start" }));
  assert.equal(candidate!.supported, false);
  assert.match(candidate!.reason!, /Command-backed Transition leaving a CompositeState is not supported/);
});

test("member-transition guards and Condition sets survive expansion into several concrete destinations", async () => {
  const { evaluateEligibility } = await import("../src/modules/condition.js");
  const graph = graphOf({ "urn:j": { entries: { "urn:e": "urn:row" }, states: { "urn:row": {} }, transitions: { "urn:alternative": { from: "urn:row", to: "urn:row" } } } }, {
    collections: { "urn:rows": { member: "urn:row", memberTransitions: { "urn:next": { from: "urn:row", to: "urn:row" } } } }
  });
  const scope = [{ journey: "urn:j" }];
  const members = ["a", "b", "c"].map((key) => ({ collection: "urn:rows", scope, key }));
  const model = modelWith({ graph, condition: {
    guards: new Map([["urn:next", "urn:allowed"], ["urn:alternative", "urn:otherwise"]]),
    conditionSets: new Map([["urn:choice", { id: "urn:choice", transitions: ["urn:next", "urn:alternative"] }]])
  } });
  const kernel = createKernel(model, { structure: {
    arrivals: [{ entry: "urn:e", scope, members: [members[0]!] }],
    movements: [{ source: { scope, vertex: "urn:row", member: "a" }, transition: "urn:next", destinations: members.slice(1) }]
  } });
  const candidates = kernel.candidates(kernel.open({ entry: "urn:e" }));
  const concrete = candidates.filter((candidate) => candidate.edge === "urn:next");
  assert.equal(concrete.length, 2);
  assert.ok(concrete.every((candidate) => candidate.guard === "urn:allowed" && candidate.conditionSets.includes("urn:choice")));
  const eligibility = evaluateEligibility(candidates, { intended: ["urn:allowed"], assumptions: {} });
  assert.equal(eligibility.eligible.length, 2);
  assert.equal(eligibility.excluded[0]!.candidate.edge, "urn:alternative");
  assert.deepEqual(eligibility.diagnostics, []);
});
