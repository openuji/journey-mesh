/**
 * The RC4 golden corpus: what the RC4 binding compiles today, frozen as the baseline the ED binding is checked against.
 * Every input is compiled with no selection and with each of its Journeys, and projected to its journey map.
 * `UPDATE_UJG_GOLDEN=1 pnpm test` rewrites the expected files. Review that diff: a change you did not intend is a
 * bug to fix, not a baseline to accept.
 */
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import test from "node:test";

import { compileUjgJourneyPlan, toJourneyMapDocument, UjgCompileError, type UjgDocument } from "../src/index.js";

const corpus = new URL("./fixtures/golden/rc4/", import.meta.url);
const inputs = new URL("inputs/", corpus);
const expected = new URL("expected/", corpus);

type Selection = { journeyId?: string };
type GoldenCase = Selection & ({ plan: unknown } | { error: { code: string; message: string } });

const journeyIds = (document: UjgDocument): string[] =>
  (document.nodes ?? []).filter((node) => [node["@type"]].flat().includes("Journey")).map((node) => node["@id"]);

/** A compile error is part of the baseline; any other failure is a broken test. */
const compileCase = (document: UjgDocument, selection: Selection): Promise<GoldenCase> =>
  compileUjgJourneyPlan(structuredClone(document), selection).then(
    (plan) => ({ ...selection, plan }),
    (error: unknown) => {
      if (!(error instanceof UjgCompileError)) throw error;
      return { ...selection, error: { code: error.code, message: error.message } };
    }
  );

async function golden(document: UjgDocument) {
  const selections: Selection[] = [{}, ...journeyIds(document).map((journeyId) => ({ journeyId }))];
  const cases: GoldenCase[] = [];
  for (const selection of selections) cases.push(await compileCase(document, selection));
  return { cases, view: toJourneyMapDocument(structuredClone(document)) };
}

/** Keys in code-point order, so the files do not depend on the locale and a diff shows only real changes. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]));
}
const canonicalJson = (value: unknown) => `${JSON.stringify(sortKeys(value), null, 2)}\n`;
const expectedName = (input: string) => input.replace(/\.jsonld$/, ".json");

const inputNames = (await readdir(inputs)).filter((name) => name.endsWith(".jsonld")).sort();

for (const input of inputNames) {
  test(`RC4 golden ${input} (UPDATE_UJG_GOLDEN=1 pnpm test rewrites it)`, async () => {
    const document = JSON.parse(await readFile(new URL(input, inputs), "utf8")) as UjgDocument;
    const actual = canonicalJson(await golden(document));
    const file = new URL(expectedName(input), expected);
    if (process.env.UPDATE_UJG_GOLDEN === "1") { await mkdir(expected, { recursive: true }); await writeFile(file, actual); }
    assert.equal(actual, await readFile(file, "utf8"));
  });
}

test("every golden input has exactly one expected file, and no expected file lacks its input", async () => {
  const files = (await readdir(expected)).filter((name) => name.endsWith(".json")).sort();
  assert.deepEqual(files, inputNames.map(expectedName));
});
