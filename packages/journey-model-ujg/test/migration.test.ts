// Every RC4 golden case compiles from its ED counterpart to the same plan, except for the differences migration.json
// lists with their reasons; a case without a counterpart fails with its listed error.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import type { JourneyPlan, JourneyPlanOperation } from "@openuji/journey-execution-model";

import { isDeepStrictEqual } from "node:util";

import { compileUjgJourneyPlan, loadUjgDocumentGraph, toJourneyMapDocument } from "../src/index.js";
import { buildUjgModel } from "../src/model/build.js";

const golden = new URL("./fixtures/golden/", import.meta.url);
type Difference = { sequence: number; field: "entryOpening"; entry: string; entryBinding: string; reason: string };
type Case = {
  rc4: { input: string; journeyId: string | null };
  ed: { input: string; scenario?: string; journeyId?: string };
  operations?: Difference[];
  error?: string;
  reason?: string;
};
type ViewDifference = { path: string; rc4?: unknown; ed?: unknown; reason: string };
type Migration = {
  plan: { fields: string[] }; operationFields: Record<string, string>; references: Record<string, string>; steps: Record<string, string[]>; cases: Case[];
  views: { replaced: Record<string, string>; inputs: Record<string, { rc4: string; differences: ViewDifference[] }> };
};

const migration = JSON.parse(await readFile(new URL("migration.json", golden), "utf8")) as Migration;
const expectedPlans = async (input: string) =>
  (JSON.parse(await readFile(new URL(`rc4/expected/${input.replace(/\.jsonld$/, ".json")}`, golden), "utf8")) as { cases: { journeyId?: string; plan?: JourneyPlan }[] }).cases;
const edInput = (name: string) => new URL(`ed/inputs/${name}`, golden);

/** An operation without the listed reference keys and operation fields. */
function listed(operation: JourneyPlanOperation): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(operation)) as Record<string, unknown> & { source?: { references?: Record<string, unknown> } };
  for (const field of Object.keys(migration.operationFields)) delete copy[field];
  for (const key of Object.keys(migration.references)) delete copy.source?.references?.[key];
  return copy;
}

test("migration.json covers every RC4 golden case, each listed difference has a reason, and every case is unique", async () => {
  const listedCases = new Set(migration.cases.map((item) => `${item.rc4.input} ${item.rc4.journeyId}`));
  assert.equal(listedCases.size, migration.cases.length);
  for (const input of (await readdir(new URL("rc4/inputs/", golden))).sort()) {
    for (const item of await expectedPlans(input)) assert.ok(listedCases.has(`${input} ${item.journeyId ?? null}`), `${input} ${item.journeyId}`);
  }
  for (const item of migration.cases) {
    assert.ok(item.error ? item.reason : item.ed.scenario, `${item.rc4.input} ${item.rc4.journeyId}`);
    for (const difference of item.operations ?? []) assert.ok(difference.reason.length > 20);
  }
  for (const reason of [...Object.values(migration.operationFields), ...Object.values(migration.references)]) assert.ok(reason.length > 10);
});

test("each mapped ED case equals its RC4 golden plan except for the listed differences", async () => {
  let compared = 0;
  for (const item of migration.cases.filter((entry) => !entry.error)) {
    const expected = (await expectedPlans(item.rc4.input)).find((entry) => (entry.journeyId ?? null) === item.rc4.journeyId)!.plan!;
    const actual = await compileUjgJourneyPlan(edInput(item.ed.input), { journeyId: item.ed.scenario });
    const name = `${item.ed.input} ${item.ed.scenario}`;
    assert.equal(actual.operations.length, expected.operations.length, name);
    actual.operations.forEach((operation, index) => {
      const copy = listed(operation);
      const difference = (item.operations ?? []).find((entry) => entry.sequence === index);
      if (difference) {
        assert.deepEqual([operation.entryOpening?.entry.id, operation.entryOpening?.entryBinding.id], [difference.entry, difference.entryBinding], `${name} ${index}`);
        delete copy[difference.field];
      }
      assert.equal(typeof operation.opensEntry, "boolean", `${name} ${index}`);
      assert.deepEqual(copy, listed(expected.operations[index]), `${name} ${operation.id}`);
      const rc4Step = expected.operations[index].source!.references!.stepId as string;
      assert.ok(migration.steps[rc4Step].includes(operation.source!.references!.stepId as string), `${name} ${index} step`);
      compared += 1;
    });
    assert.ok(actual.id.includes(":plan:ujg-ed:") && actual.source?.references?.specVersion === "ed", name);
  }
  assert.ok(compared > 100, `compared ${compared} operations`);
});

test("cases without an ED counterpart fail with their listed error", async () => {
  for (const item of migration.cases.filter((entry) => entry.error)) {
    await assert.rejects(compileUjgJourneyPlan(edInput(item.ed.input), item.ed.journeyId ? { journeyId: item.ed.journeyId } : {}), (error: unknown) => (error as Error).message === item.error, `${item.ed.input} ${item.ed.journeyId}`);
  }
});

test("every ED Step belongs to exactly one Scenario, and every mapped RC4 Step has an ED Step", async () => {
  const mapped = new Set(Object.values(migration.steps).flat());
  for (const input of (await readdir(new URL("ed/inputs/", golden))).sort()) {
    const model = buildUjgModel(await loadUjgDocumentGraph(edInput(input)));
    for (const step of model.steps.keys()) {
      assert.equal([...model.scenarios.values()].filter((scenario) => scenario.steps.includes(step)).length, 1, `${input} ${step}`);
    }
    for (const step of Object.keys(migration.steps).filter((id) => model.steps.has(id))) assert.ok(mapped.has(step));
  }
  for (const [rc4, ed] of Object.entries(migration.steps)) assert.ok(ed.length >= 1, rc4);
});

/** Leaf values of a view by path; arrays are leaves. */
const leaves = (value: unknown, path = ""): [string, unknown][] => value && typeof value === "object" && !Array.isArray(value)
  ? Object.entries(value).flatMap(([key, item]) => leaves(item, `${path}/${key}`)) : [[path, value]];

test("each ED journey map equals its RC4 view except for the replaced phases and the listed differences", async () => {
  const replaced = Object.keys(migration.views.replaced);
  const outside = (entries: [string, unknown][]) => new Map(entries.filter(([path]) => !replaced.some((prefix) => path.startsWith(prefix))));
  assert.deepEqual(Object.keys(migration.views.inputs).sort(), (await readdir(new URL("ed/inputs/", golden))).sort());
  for (const [input, listedView] of Object.entries(migration.views.inputs)) {
    const ed = outside(leaves(JSON.parse(JSON.stringify(toJourneyMapDocument(await loadUjgDocumentGraph(edInput(input)))))));
    const rc4 = outside(leaves((JSON.parse(await readFile(new URL(`rc4/expected/${listedView.rc4.replace(/\.jsonld$/, ".json")}`, golden), "utf8")) as { view: unknown }).view));
    const differences = [...new Set([...ed.keys(), ...rc4.keys()])].filter((path) => !isDeepStrictEqual(ed.get(path), rc4.get(path))).sort();
    assert.deepEqual(differences, listedView.differences.map((item) => item.path).sort(), input);
    for (const item of listedView.differences) {
      assert.deepEqual([rc4.get(item.path), ed.get(item.path)], [item.rc4, item.ed], `${input} ${item.path}`);
      assert.ok(item.reason.length > 20);
    }
  }
});
