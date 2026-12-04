import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runReader } from "@openuji/journey-run-record/node";
import { buildReport, jsonReader, loadReportModel } from "../src/index.js";
import { collectivesTest } from "./collectives-fixture.js";
import { fixtureConfig, suiteRun, writeRun } from "./fixtures.js";

test("loadReportModel validates format, kind, relative hrefs, and verdict agreement", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "report-validate-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeRun(dir, suiteRun([await collectivesTest()]));
  const { model } = await buildReport(dir, { config: fixtureConfig() });

  // Mismatched ok between report.json and tests/<id>.json
  const testModelPath = join(dir, model.tests[0]!.href);
  const rawTest = JSON.parse(await readFile(testModelPath, "utf8")) as { ok: boolean };
  rawTest.ok = !rawTest.ok;
  await writeFile(testModelPath, JSON.stringify(rawTest));
  const loaded = await loadReportModel(jsonReader(runReader(dir)));
  await assert.rejects(loaded.loadTest(model.tests[0]!.id), /does not match report\.json/);

  // Escaping href in report.json
  const reportPath = join(dir, "report/report.json");
  const badHref = structuredClone(model);
  (badHref.tests[0] as { href: string }).href = "../escape.json";
  await writeFile(reportPath, JSON.stringify(badHref));
  await assert.rejects(loadReportModel(jsonReader(runReader(dir))), /Invalid run record reference/);

  // Comparison kind missing comparison payload
  await writeFile(reportPath, JSON.stringify({ ...model, kind: "comparison", tests: [] }));
  await assert.rejects(loadReportModel(jsonReader(runReader(dir))), /must include comparison data/);
});
