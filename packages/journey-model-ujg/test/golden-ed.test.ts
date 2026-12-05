/**
 * The ED golden corpus: every ED input compiled with no selection and with each of its Scenarios, and projected to
 * its journey map. `UPDATE_UJG_GOLDEN=1 pnpm test` rewrites the expected files. Review that diff: a change you did not
 * intend is a bug to fix, not a baseline to accept.
 */
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import test from "node:test";

import { compileUjgJourneyPlan, loadUjgDocumentGraph, toJourneyMapDocument, UjgCompileError } from "../src/index.js";
import { buildUjgModel } from "../src/model/build.js";

const corpus = new URL("./fixtures/golden/ed/", import.meta.url);
const inputs = new URL("inputs/", corpus);
const expected = new URL("expected/", corpus);

type Selection = { journeyId?: string };
type GoldenCase = Selection & ({ plan: unknown } | { error: { code: string; message: string } });

/** A compile error is part of the baseline; any other failure is a broken test. */
const compileCase = (input: URL, selection: Selection): Promise<GoldenCase> =>
  compileUjgJourneyPlan(input, selection).then(
    (plan) => ({ ...selection, plan }),
    (error: unknown) => {
      if (!(error instanceof UjgCompileError)) throw error;
      return { ...selection, error: { code: error.code, message: error.message } };
    }
  );

async function golden(input: URL) {
  const graph = await loadUjgDocumentGraph(input);
  const scenarios = [...buildUjgModel(graph).scenarios.keys()].sort();
  const cases: GoldenCase[] = [];
  for (const selection of [{}, ...scenarios.map((journeyId) => ({ journeyId }))]) cases.push(await compileCase(input, selection));
  return { cases, view: toJourneyMapDocument(graph) };
}

/** Keys in code-point order, so the files do not depend on the locale and a diff shows only real changes. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]));
}
const canonicalJson = (value: unknown) => `${JSON.stringify(sortKeys(value), null, 2)}\n`;
const expectedName = (input: string) => input.replace(/\.yamlld$/, ".json");
const inputNames = (await readdir(inputs)).filter((name) => name.endsWith(".yamlld")).sort();

for (const input of inputNames) {
  test(`ED golden ${input} (UPDATE_UJG_GOLDEN=1 pnpm test rewrites it)`, async () => {
    const actual = canonicalJson(await golden(new URL(input, inputs)));
    const file = new URL(expectedName(input), expected);
    if (process.env.UPDATE_UJG_GOLDEN === "1") { await mkdir(expected, { recursive: true }); await writeFile(file, actual); }
    assert.equal(actual, await readFile(file, "utf8"));
  });
}

test("every ED golden input has exactly one expected file, and no expected file lacks its input", async () => {
  const files = (await readdir(expected)).filter((name) => name.endsWith(".json")).sort();
  assert.deepEqual(files, inputNames.map(expectedName));
});
