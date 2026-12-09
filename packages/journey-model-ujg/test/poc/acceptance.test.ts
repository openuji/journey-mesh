// The three Stage 9a implementations at equal scope: the shared acceptance suite, where faulty extensions are refused,
// whole-corpus parity with the kernel, and the corpus run time of each with the production kernel alongside.
import assert from "node:assert/strict";
import { before, it } from "node:test";

import { acceptance, cases } from "./acceptance.js";
import { parityAtStage9, parityAtStage9a, timeOver } from "./differential.js";
import { refusals, refusedAt } from "./faults.js";
import { buildCorpus, type FixtureCorpus } from "./harness.js";
import { implementations, primitivesAtStage9, production, typedDeltaAtStage9 } from "./implementations.js";
import { loadModels, pocCorpus, type Models } from "./scenarios.js";

let models: Models;
let corpus: readonly FixtureCorpus[];
before(async () => {
  models = await loadModels();
  corpus = [...await buildCorpus(), ...await pocCorpus(models)];
});

for (const implementation of Object.values(implementations)) {
  it(`${implementation.name} passes the shared Stage 9a acceptance suite`, () => assert.deepEqual(acceptance(implementation, models), []));
}

it("the production kernel fails the acceptance cases Stage 9a adds, so the suite discriminates", (t) => {
  const failures = acceptance(production, models);
  t.diagnostic(`${failures.length} of ${cases(models).length} cases fail at Stage 9`);
  assert.ok(failures.length > 0 && failures.length < cases(models).length);
});

for (const name of Object.keys(refusedAt) as (keyof typeof refusedAt)[]) {
  it(`${implementations[name].name} refuses the faulty extensions where measured: ${JSON.stringify(refusedAt[name])}`, () =>
    assert.deepEqual(refusals(name, models), refusedAt[name]));
}

it("every implementation matches the kernel on the corpus; Stage 9a departures match §5, the kernel's footprint and each other", (t) => {
  const { candidates, deliberate, mismatches } = parityAtStage9a(production, Object.values(implementations), corpus);
  t.diagnostic(JSON.stringify({ fixtures: corpus.length, candidates, deliberate }));
  assert.deepEqual(mismatches, []);
  assert.ok(deliberate > 0);
});

for (const implementation of [primitivesAtStage9, typedDeltaAtStage9]) {
  it(`${implementation.name} equals the production kernel on every candidate`, () => assert.deepEqual(parityAtStage9(production, implementation, corpus), []));
}

it("corpus run time of every implementation, the production kernel alongside", (t) => {
  for (const implementation of [production, ...Object.values(implementations)]) t.diagnostic(`${implementation.name}: ${timeOver(implementation, corpus)} ms`);
});
