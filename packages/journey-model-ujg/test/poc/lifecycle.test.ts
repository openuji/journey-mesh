// Cases beyond parity, for both forms: the Stage 9a reference experience, nested propagation, negatives, an
// XTransition added as direct intent only, and kernel parity on the PoC fixtures.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { stage9aRules } from "./declarative/rules.js";
import { declarativeForm, typedForm, xRules } from "./scenarios.js";
import { contextOf, suites, type Context } from "./suites.js";
import { constructs } from "./typed/front.js";

let context: Context;
before(async () => { context = await contextOf(); });

for (const form of [declarativeForm(), typedForm()]) {
  describe(`${form.name} form`, () => {
    for (const [name, suite] of Object.entries(suites)) it(name, () => assert.deepEqual(suite(form, context), []));
  });
}

it("adds the XTransition as new direct intent only", () => {
  assert.deepEqual(Object.keys(xRules).filter((name) => name in stage9aRules), []);
  assert.equal("x" in constructs, false);
});
