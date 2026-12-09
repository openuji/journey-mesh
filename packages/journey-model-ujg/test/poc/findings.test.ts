// Invariant breaks the proof of concept found in the current kernel. Each case states what the specification
// requires and is marked todo, so it reports the break without failing the run.
import assert from "node:assert/strict";
import { it } from "node:test";

import { createKernel } from "../../src/semantics/kernel.js";
import { loadModels, siblingDuringInvocation } from "./scenarios.js";

it("a sibling child Journey's supported local Transition stays available during an invocation (spec 343)", {
  todo: "the D10 scope constraint denies it as constraint, against 'Supported subset' in docs/architecture.md"
}, async (t) => {
  const kernel = createKernel((await loadModels()).invocation);
  const footerStep = kernel.candidates(siblingDuringInvocation).find((candidate) => candidate.edge === "urn:t:footer-step" && candidate.source === "o5");
  assert.ok(footerStep?.supported);
  const denial = kernel.denialFor(siblingDuringInvocation, footerStep);
  t.diagnostic(JSON.stringify(denial));
  assert.equal(denial, undefined);
});
