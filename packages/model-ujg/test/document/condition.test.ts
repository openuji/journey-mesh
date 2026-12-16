// Condition: named circumstances, the transitions they guard and the sets they form.
import assert from "node:assert/strict";
import test from "node:test";

import { edContext, find } from "../ed-fixtures.js";
import { documentOf, edit, invalid, load, modelOf, recordsOf, startToDone } from "../support/documents.js";

test("a guard belongs to the Condition model and names its transition; the Graph record does not mention it", async () => {
  const { condition, graph } = await modelOf(documentOf(["graph", "condition"], ...startToDone({ condition: "urn:signed-in" }),
    { id: "urn:signed-in", type: "Condition", label: "Signed in" },
    { id: "urn:set", type: "ConditionalTransitionSet", conditionTransitions: ["urn:go"] }
  ));
  assert.deepEqual(recordsOf(condition.conditions), [{ id: "urn:signed-in", label: "Signed in" }]);
  assert.deepEqual(recordsOf(condition.conditionSets), [{ id: "urn:set", transitions: ["urn:go"] }]);
  assert.deepEqual([...condition.guards], [["urn:go", "urn:signed-in"]]);
  assert.deepEqual(graph.transitions.get("urn:go"), { id: "urn:go", kind: "transition", from: "urn:start", to: "urn:done" });
});

test("a ConditionalTransitionSet names its transitions", async () => {
  await invalid(documentOf(["condition"], { id: "urn:set", type: "ConditionalTransitionSet" }), /urn:set\.conditionTransitions is required/);
});

type Json = Record<string, unknown>;

test("Conditions: only Steps declare them, each names a Condition, and conditional sets share a source", async () => {
  await invalid(await edit("scenario-example-04.yamlld", (document) => { find(document, "#enter-address").conditions = ["#address-form"]; }), /must reference Condition/);
  await invalid(await edit("scenario-example-04.yamlld", (document) => { find(document, "#checkout").conditions = ["#billing-required"]; }), /conditions is on the wrong node type/);
  await invalid(await edit("scenario-example-05.yamlld", (document) => { delete find(document, "#reject-credentials").condition; }), /must have exactly one condition/);
  await invalid(await edit("scenario-example-05.yamlld", (document) => { find(document, "#reject-credentials").from = "#login-error"; }), /share a common source State/);
  await invalid(await edit("condition-example-06.yamlld", (document) => {
    const cart = find(document, "urn:ujg:state:cart");
    find(document, "urn:ujg:state:payment").toEntryTransitions = cart.toEntryTransitions;
    delete cart.toEntryTransitions;
  }), /share a common source State/);
  await invalid(await edit("condition-example-07.yamlld", (document) => {
    const article = find(document, "urn:ujg:state:article");
    const [invoking, outgoing] = article.toEntryTransitions as Json[];
    article.toEntryTransitions = [invoking];
    (find(document, "urn:ujg:journey:reading").states as Json[]).push({ id: "urn:ujg:state:other", type: "State", toEntryTransitions: [outgoing] });
  }), /share a common source State/);
  await load(await edit("condition-example-07.yamlld", (document) => {
    (document["@context"] as string[]).push(edContext("effect"));
    document.nodes.push({ id: "urn:ujg:effect:open-privacy", type: "Effect" });
    find(document, "urn:ujg:it:adjust-privacy-settings").effect = "urn:ujg:effect:open-privacy";
  }));
});
