// Effect: what taking a transition produces and consumes.
import assert from "node:assert/strict";
import test from "node:test";

import { documentOf, invalid, modelOf, recordsOf, startToDone } from "../support/documents.js";

const sending = () => documentOf(["graph", "effect", "artifact"], ...startToDone({ effect: "urn:send" }),
  { id: "urn:send", type: "Effect", producedResources: ["urn:mail", "urn:quota"], consumedResources: ["urn:draft"] },
  { id: "urn:draft", type: "EffectResource" }, { id: "urn:quota", type: "EffectResource" }, { id: "urn:mail", type: "Artifact" }
);

test("an Effect belongs to the Effect model and names its transition; the Graph record does not mention it", async () => {
  const { effect, graph } = await modelOf(sending());
  assert.deepEqual(recordsOf(effect.effects), [{ id: "urn:send", produced: ["urn:mail", "urn:quota"], consumed: ["urn:draft"] }]);
  assert.deepEqual([...effect.transitionEffects], [["urn:go", "urn:send"]]);
  assert.deepEqual(graph.transitions.get("urn:go"), { id: "urn:go", kind: "transition", from: "urn:start", to: "urn:done" });
});

test("every Artifact is an EffectResource", async () => {
  assert.deepEqual(recordsOf((await modelOf(sending())).effect.effectResources), [{ id: "urn:draft" }, { id: "urn:mail" }, { id: "urn:quota" }]);
});

test("an Effect acts on EffectResources only", async () => {
  await invalid(documentOf(["graph", "effect"], ...startToDone({ effect: "urn:send" }), { id: "urn:send", type: "Effect", producedResources: ["urn:start"] }), /urn:start must reference EffectResource/);
});
