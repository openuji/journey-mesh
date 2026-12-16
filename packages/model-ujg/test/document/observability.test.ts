// Observability: how a Surface is recognised, and the Conditions that hold for a member by what is recognised in it.
import assert from "node:assert/strict";
import test from "node:test";

import { find } from "../ed-fixtures.js";
import { documentOf, edit, fixture, invalid, modelOf, recordsOf, specDocument, startToDone } from "../support/documents.js";

test("bindings, events, modality profiles, locators and instance resolvers become records", async () => {
  const { observability } = await modelOf(documentOf(["graph", "surface", "l10n", "observability"], ...startToDone(),
    { id: "urn:surface", type: "Surface", graphNode: "urn:start" },
    { id: "urn:binding", type: "ObservationBinding", observeSurface: "urn:surface", observationEvent: "urn:seen", expectedMatchCount: 0, locators: ["urn:row", "urn:pixel"], surfaceInstanceResolver: "urn:by-row" },
    { id: "urn:seen", type: "ObservationEvent", requiredInputModalityProfiles: ["urn:keys"] },
    { id: "urn:keys", type: "InputModalityProfile", inputModalities: ["ujgobservability:keyboard"] },
    { id: "urn:row", type: "AccessibleLocator", role: "row", accessibleName: { id: "urn:name", type: "MessageMeta" }, accessibleFeatures: ["urn:index"], contextLocators: ["urn:grid"] },
    { id: "urn:grid", type: "AccessibleLocator", role: "grid" },
    { id: "urn:pixel", type: "CustomLocator", extensions: { "urn:vendor:locator": { x: 1 } } },
    { id: "urn:index", type: "AccessibleFeature", accessibleFeatureName: "rowindex", accessibleFeatureValue: "2" },
    { id: "urn:by-row", type: "SurfaceInstanceResolver", instanceKeyFeature: "urn:index" }
  ));
  assert.deepEqual(recordsOf(observability.observationBindings), [
    { id: "urn:binding", surface: "urn:surface", event: "urn:seen", expectedMatchCount: 0, locators: ["urn:pixel", "urn:row"], instanceResolver: "urn:by-row" }
  ]);
  assert.deepEqual(recordsOf(observability.observationEvents), [{ id: "urn:seen", requiredInputModalityProfiles: ["urn:keys"] }]);
  assert.deepEqual(recordsOf(observability.inputModalityProfiles), [{ id: "urn:keys", modalities: ["observability:keyboard"] }]);
  assert.deepEqual(recordsOf(observability.locators), [
    { id: "urn:grid", kind: "accessible", role: "grid", features: [], relations: [], contexts: [] },
    { id: "urn:row", kind: "accessible", role: "row", accessibleName: "urn:name", features: ["urn:index"], relations: [], contexts: ["urn:grid"] },
    { id: "urn:pixel", kind: "custom", extensions: { "urn:vendor:locator": { x: 1 } } }
  ]);
  assert.deepEqual(recordsOf(observability.features), [{ id: "urn:index", name: "rowindex", value: "2" }]);
  assert.deepEqual(recordsOf(observability.instanceResolvers), [{ id: "urn:by-row", feature: "urn:index" }]);
});

test("the standard input modalities exist in every document", async () => {
  const { observability } = await modelOf(documentOf(["graph"], ...startToDone()));
  assert.deepEqual([...observability.inputModalities.keys()], ["observability:keyboard", "observability:pointer"]);
});

test("a binding names what it observes, and a match count is a cardinality", async () => {
  await invalid(fixture((document) => { delete find(document, "urn:binding:start").observationEvent; }), /urn:binding:start\.observationEvent is required/);
  for (const count of [-1, 1.5, "1"]) {
    await invalid(fixture((document) => { find(document, "urn:binding:start").expectedMatchCount = count; }), /expectedMatchCount must be a non-negative integer/);
  }
  await invalid(fixture((document) => { delete find(document, "urn:locator").role; }), /must constrain an accessible object/);
});

const options = "observability-example-14.yamlld";
const base = "https://example.com/ujg/observability/options#";

test("an ObservableCondition is a Condition that names a collection and the locators that all have to match in a member", async () => {
  const { condition, observability, scenario } = await modelOf(await specDocument(options));
  assert.deepEqual(recordsOf(observability.observableConditions), ["Delete", "Rename"].map((name) => (
    { id: `${base}${name}Condition`, collection: `${base}OptionsCollection`, locators: [`${base}${name}Locator`] }
  )));
  assert.deepEqual([...condition.conditions.keys()], [...observability.observableConditions.keys()]);
  assert.deepEqual(scenario.steps.get(`${base}RenameStep`)!.conditions, [`${base}RenameCondition`]);
});

test("an ObservableCondition declares one StateCollection and at least one locator", async () => {
  const rename = "#RenameCondition";
  await invalid(await edit(options, (document) => { delete find(document, rename).collection; }), /RenameCondition\.collection is required/);
  await invalid(await edit(options, (document) => { delete find(document, rename).locators; }), /RenameCondition\.locators is required/);
  await invalid(await edit(options, (document) => { find(document, rename).collection = "#FileExperience"; }), /FileExperience must reference StateCollection/);
  await invalid(await edit(options, (document) => { find(document, rename).locators = ["#RenameName"]; }), /RenameName must reference AccessibleLocator or CustomLocator/);
  await invalid(await edit(options, (document) => { find(document, "#RenameLocator").collection = "#OptionsCollection"; }), /collection is on the wrong node type/);
});
