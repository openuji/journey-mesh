// Dropping any shared closure rule (declarative) or closure step (typed) must make at least one suite fail: the cheap
// lifecycle suites first, whole-corpus parity with the kernel only for a mutant they all miss.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { sharedRules } from "./declarative/rules.js";
import { buildCorpus, mismatchesOf, type FixtureCorpus } from "./harness.js";
import { declarativeForm, typedForm, type Form } from "./scenarios.js";
import { contextOf, suites, type Context } from "./suites.js";
import { closure } from "./typed/front.js";

let context: Context;
let corpus: readonly FixtureCorpus[];
before(async () => {
  context = await contextOf();
  corpus = await buildCorpus();
});

/** A mutant that throws fails its test as surely as one that answers wrongly. */
function attempt(run: () => readonly string[]): readonly string[] {
  try { return run(); } catch (error) { return [`throws: ${error instanceof Error ? error.message : String(error)}`]; }
}

/** The first suite a mutant fails, with its first failure. */
function killedBy(form: Form): string | undefined {
  for (const [name, suite] of Object.entries(suites)) {
    const [failure] = attempt(() => suite(form, context));
    if (failure) return `${name}: ${failure}`;
  }
  const [mismatch] = attempt(() => mismatchesOf(form.stage9, corpus, 1));
  return mismatch && `parity: ${mismatch}`;
}

const mutants: Readonly<Record<string, readonly (readonly [string, () => Form])[]>> = {
  declarative: Object.keys(sharedRules).map((rule) => [rule, () => declarativeForm([rule])] as const),
  typed: Object.keys(closure).map((step) => [step, () => typedForm([step])] as const)
};

for (const [form, list] of Object.entries(mutants)) {
  describe(`${form} mutants`, () => {
    for (const [name, build] of list) {
      it(`without ${name}`, (t) => {
        const killer = killedBy(build());
        t.diagnostic(`killed by ${killer?.slice(0, 160)}`);
        assert.ok(killer, `${form} without ${name} passes every suite`);
      });
    }
  });
}
