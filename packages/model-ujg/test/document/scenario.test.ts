// Scenario: ordered Steps over CompositeStates and other Scenarios.
import assert from "node:assert/strict";
import test from "node:test";

import { expandScenario } from "../../src/modules/scenario.js";
import { find } from "../ed-fixtures.js";
import { edit, invalid, modelOf, specDocument } from "../support/documents.js";

const base = "https://example.com/ujg/scenario/reuse#";

test("a Scenario lists its Steps in previous order; a Step knows what kind of subject it has", async () => {
  const { scenario } = await modelOf(await specDocument("scenario-example-04.yamlld"));
  assert.deepEqual(scenario.scenarios.get(`${base}checkout`), { id: `${base}checkout`, steps: ["shipping-address", "billing-address", "review-address"].map((id) => base + id) });
  assert.deepEqual(scenario.steps.get(`${base}shipping-address`), {
    id: `${base}shipping-address`, scenario: `${base}checkout`, subject: `${base}address`, subjectKind: "scenario", conditions: [`${base}shipping-required`]
  });
  assert.deepEqual(scenario.steps.get(`${base}enter-address`), {
    id: `${base}enter-address`, scenario: `${base}address`, subject: `${base}address-form`, subjectKind: "composite", conditions: [`${base}address-editable`]
  });
});

test("the experience a document declares depends on neither the order of its nodes nor that of their sets", async () => {
  const authored = await specDocument("scenario-example-04.yamlld");
  const reversed = { ...authored, nodes: [...authored.nodes].reverse().map((node) => (Array.isArray(node.conditions) ? { ...node, conditions: [...node.conditions].reverse() } : node)) };
  const [expected, actual] = await Promise.all([authored, reversed].map(async (document) => expandScenario((await modelOf(document)).scenario, `${base}checkout`)));
  assert.deepEqual(actual, expected);
  assert.equal(expected!.length, 3);
});

test("a Step names its Scenario and its subject", async () => {
  await invalid(await edit("scenario-example-04.yamlld", (document) => { delete find(document, "#enter-address").subject; }), /enter-address\.subject is required/);
});

test("Scenario structure: one root, one acyclic chain, a subject of the right class and no reference cycles", async () => {
  const reuse = "scenario-example-04.yamlld";
  await invalid(await edit(reuse, (document) => { delete find(document, "#billing-address").previous; }), /exactly one root Step/);
  await invalid(await edit(reuse, (document) => {
    find(document, "#billing-address").previous = "#review-address";
    find(document, "#review-address").previous = "#billing-address";
  }), /single connected, acyclic chain/);
  await invalid(await edit(reuse, (document) => { find(document, "#enter-address").subject = "#checkout"; }), /Scenario reference cycle/);
  await invalid(await edit(reuse, (document) => { find(document, "#enter-address").subject = "#address-fields"; }), /must reference CompositeState or Scenario/);
  await invalid(await edit(reuse, (document) => { find(document, "#review-address").previous = "#enter-address"; }), /previous must reference a Step of/);
  await invalid(await edit(reuse, (document) => { document.nodes = document.nodes.filter((item) => item.id !== "#enter-address"); }), /at least one Step/);
  await invalid(await edit(reuse, (document) => { find(document, "#enter-address").scenario = ["#address", "#checkout"]; }), /scenario must be one IRI reference/);
});
