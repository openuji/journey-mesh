import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import type { JourneyPlan, JourneyPlanOperation } from "@openuji/journey-execution-model";

import { loadUjgDocumentGraph, type UjgDocument } from "../src/index.js";
import { buildUjgModel } from "../src/model/build.js";
import { lowerStep, type LowerInstruction } from "../src/lowering/lower.js";
import { expandScenario } from "../src/planner/resolvers/scenario/scenario.js";
import { readUjgText } from "../src/text.js";

type Json = Record<string, unknown>;
const spec = new URL("./fixtures/ed/spec/", import.meta.url);
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const modelOf = async (document: unknown) => buildUjgModel(await loadUjgDocumentGraph(structuredClone(document) as UjgDocument));
const specModel = async (name: string) => modelOf(readUjgText(await readFile(new URL(name, spec), "utf8")));

test("the model resolves composition: entry transitions know the States that offer them", async () => {
  const model = await specModel("graph-example-25.yamlld");
  const composition = model.entryTransitions.get("urn:ct:open-category")!;
  assert.equal(composition.kind, "composition");
  assert.deepEqual(composition.sources, ["urn:state:header"]);
  assert.equal(model.vertices.get("urn:state:header")!.journey, "urn:journey:header");
  const page = model.vertices.get("urn:state:page")!;
  assert.equal(page.kind, "composite");
  assert.ok(page.kind === "composite" && ["urn:journey:body", "urn:journey:header"].every((child) => page.subjourneys.includes(child)));
  assert.ok(Object.isFrozen(model) && Object.isFrozen(composition));
});

const reuse = "https://example.com/ujg/scenario/reuse#";
const short = (ids: Iterable<string>) => [...ids].map((id) => id.split("#")[1]);

test("expansion of reused Scenarios: distinct paths, conditions by expansion path, never along previous", async () => {
  const steps = expandScenario(await specModel("scenario-example-04.yamlld"), `${reuse}checkout`);
  assert.deepEqual(steps.map((step) => short(step.scenarioPath)), [["shipping-address", "enter-address"], ["billing-address", "enter-address"], ["review-address"]]);
  assert.deepEqual(steps.map((step) => short(step.effectiveConditions).sort()), [["address-editable", "shipping-required"], ["address-editable", "billing-required"], []]);
  assert.equal(steps[0].step, steps[1].step);
  assert.deepEqual(steps.map((step) => short([step.scenario])[0]), ["address", "address", "checkout"]);
  assert.ok(steps.every((step) => step.subject === `${reuse}address-form`));
});

test("expansion follows previous order and repeats a subject that a Scenario names twice", async () => {
  const steps = expandScenario(await specModel("scenario-example-01.yamlld"), "https://example.com/ujg/scenario/checkout#checkout");
  assert.deepEqual(steps.map((step) => short([step.subject])[0]), ["shipping", "payment", "shipping"]);
  assert.ok(steps.every((step) => step.effectiveConditions.size === 0));
});

test("two Scenarios over one composite carry their own conditions without leaking into each other", async () => {
  const model = await specModel("scenario-example-05.yamlld");
  const [failed] = expandScenario(model, "https://example.com/ujg/scenario/login#failed-login");
  const [succeeded] = expandScenario(model, "https://example.com/ujg/scenario/login#successful-login");
  assert.deepEqual(short(failed.effectiveConditions), ["invalid-credentials"]);
  assert.deepEqual(short(succeeded.effectiveConditions), ["valid-credentials"]);
  assert.equal(failed.subject, succeeded.subject);
});

test("expansion does not depend on the order of nodes or of unordered sets", async () => {
  const document = readUjgText(await readFile(new URL("scenario-example-04.yamlld", spec), "utf8")) as Json & { nodes: Json[] };
  const shuffled = { ...document, nodes: [...document.nodes].reverse().map((node) => Array.isArray(node.conditions) ? { ...node, conditions: [...node.conditions].reverse() } : node) };
  const expand = async (input: unknown) => json(expandScenario(await modelOf(input), `${reuse}checkout`).map((step) => ({ ...step, effectiveConditions: [...step.effectiveConditions].sort() })));
  assert.deepEqual(await expand(shuffled), await expand(document));
});
