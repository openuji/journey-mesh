// Run with node --import tsx packages/focus/bench/concrete-search.mjs
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { replay } from "../../model-ujg/src/planner/replay.ts";
import { sameAddress } from "../../model-ujg/src/semantics/concrete.ts";
import { createConcreteKernel } from "../../model-ujg/src/semantics/kernel.ts";
import { edge, layout, model, row } from "../../model-ujg/test/support/concrete-browser.ts";
import { findPath } from "../src/search.ts";

const start = { open: { entry: "urn:e:file" }, session: { personaId: "urn:p:browser", touchpointId: "urn:tp:browser" } };
const expected = ["main/actions/C", ...row("options", "menu")];
const resumesOptions = step => sameAddress(step.after.stays?.[step.invocationReturn?.source], expected);
const limits = { maxDepth: 10, maxConfigurations: 100 };
const iterations = 30;

function workload(revision, direction) {
  const input = layout(revision);
  const kernel = createConcreteKernel(model, input, "main");
  const search = () => findPath({ model, kernel }, start, resumesOptions, limits);
  const { found } = search();
  assert.deepEqual(found.slice(1).map(s => [s.move.edge, s.move.direction]), [
    [edge("neighbor"), direction], [edge("invoke"), undefined], [edge("done"), undefined]
  ]);
  const { moves } = replay(model, { name: "return" }, [{ name: "Options of File C", steps: found }], createConcreteKernel(model, input, "main"));
  assert.deepEqual(moves[1].concrete.from, expected);
  assert.equal(moves[2].invocationReturn.source, moves[1].sourceVertex);
  return { revision, direction, search, samples: [] };
}

const cases = [workload("L1", "forward"), workload("L2", "backward")];
for (const item of cases) for (let i = 0; i < 10; i++) item.search();
for (let round = 0; round < 8; round++) {
  for (const item of cases) {
    const begin = performance.now();
    for (let i = 0; i < iterations; i++) item.search();
    item.samples.push((performance.now() - begin) / iterations);
  }
  cases.reverse();
}
for (const { revision, direction, samples } of cases) {
  const sorted = [...samples].sort((a, b) => a - b);
  console.log(JSON.stringify({ revision, direction, moves: 3, iterations, samples, medianMs: (sorted[3] + sorted[4]) / 2 }));
}
