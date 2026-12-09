// Whole-corpus parity of both forms with the semantic kernel, determinism included, and agreement between the forms.
import assert from "node:assert/strict";
import { before, it } from "node:test";

import { declarative } from "./declarative/front.js";
import { buildCorpus, disagreements, parity, type FixtureCorpus } from "./harness.js";
import { typed } from "./typed/front.js";

let corpus: readonly FixtureCorpus[];
before(async () => { corpus = await buildCorpus(); });

const fronts = { declarative: declarative(), typed: typed() };

for (const [name, front] of Object.entries(fronts)) {
  it(`${name}: every candidate of the corpus matches the kernel`, (t) => {
    const started = performance.now();
    const { mismatches, skipped, ...summary } = parity(front, corpus);
    t.diagnostic(JSON.stringify({ ...summary, ms: Math.round(performance.now() - started) }));
    assert.deepEqual(skipped, []);
    assert.deepEqual(mismatches, []);
    assert.ok(summary.candidates > 0 && summary.byKind.unsupported > 0 && summary.byKind.required > 0 && summary.byKind.constraint > 0);
  });
}

it("both forms derive the same delta and verdict facts for every candidate", () => {
  assert.deepEqual(disagreements(fronts.declarative, fronts.typed, corpus), []);
});
