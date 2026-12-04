import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runReader } from "@openuji/journey-run-record/node";
import { buildReport, jsonReader, loadReportModel } from "../src/index.js";
import { validateReportModel, validateTestModel } from "../src/model/index.js";
import { collectivesTest } from "./collectives-fixture.js";
import { fixtureConfig, suiteRun, writeRun } from "./fixtures.js";

test("loadReportModel validates report.json and test models at the production load boundary", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "report-validate-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeRun(dir, suiteRun([await collectivesTest()]));
  const { model, tests } = await buildReport(dir, { config: fixtureConfig() });

  assert.doesNotThrow(() => validateReportModel(model));
  assert.doesNotThrow(() => validateTestModel(tests[0]!, tests[0]!.id));

  // Invalid report kind
  assert.throws(() => validateReportModel({ ...model, kind: "unknown" }), /report\.kind must be one of/);

  // Comparison kind missing comparison payload
  assert.throws(() => validateReportModel({ ...model, kind: "comparison", tests: [] }), /must include comparison data/);

  // Escaping href in test summary
  const badHref = structuredClone(model);
  (badHref.tests[0] as { href: string }).href = "../escape.json";
  assert.throws(() => validateReportModel(badHref), /Invalid run record reference/);

  // Dangling view reference in test model mapStates
  const badMapView = structuredClone(tests[0]!);
  (badMapView.inputModes[0]!.mapStates as Record<string, unknown>)["nonexistent-view"] = {};
  assert.throws(() => validateTestModel(badMapView, badMapView.id), /unknown view nonexistent-view/);

  // Mismatched ok between report.json and tests/<id>.json
  const testModelPath = join(dir, model.tests[0]!.href);
  const rawTest = JSON.parse(await readFile(testModelPath, "utf8")) as { ok: boolean };
  rawTest.ok = !rawTest.ok;
  await writeFile(testModelPath, JSON.stringify(rawTest));
  const loaded = await loadReportModel(jsonReader(runReader(dir)));
  await assert.rejects(loaded.loadTest(model.tests[0]!.id), /does not match report\.json/);
});
