import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runSuite } from "@openuji/journey-host";
import { buildReport, parseReportConfig } from "@openuji/journey-reporter";
import type { AndroidAccessibilityReport } from "@openuji/journey-report-android";

test("two Android executors publish independent captures and rebuild reports for their own operations", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "android-evidence-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const modulePath = (name: string) => fileURLToPath(import.meta.resolve(name));
  const observer = (reportId: string) => ({
    use: modulePath("@openuji/journey-observer-android-accessibility/plugin"), options: { reportId }
  });
  const executor = (udid: string, ids: string[]) => ({
    use: fileURLToPath(new URL("./fixtures/android-executor.mjs", import.meta.url)), options: { udid }, observers: ids.map(observer)
  });
  const source = fileURLToPath(new URL("../ujg/setup.android.ujg.yamlld", import.meta.url));
  const journeys = ["first", "second"].map((id) => ({ id, executor: id, source, select: "urn:scenario:bob-android-setup" }));
  const config = {
    kind: "suite", outputDir: "run", model: { use: modulePath("@openuji/journey-model-ujg/plugin") },
    executors: { first: executor("one", ["one-a", "one-b"]), second: executor("two", ["two"]) },
    modalitySelectors: { touch: { use: modulePath("@openuji/journey-modality-selectors/plugin"), options: {
      id: "touch", requireMaterialization: false, modalityPreference: ["urn:openuji:input-modality:keyboard-text-entry", "urn:openuji:input:touch-tap"]
    } } },
    tests: { sharing: { journeys, inputModes: [{ id: "touch", journeys: { first: "touch", second: "touch" } }] } }
  };
  const path = join(directory, "mesh.yaml");
  await writeFile(path, JSON.stringify(config));
  const run = await runSuite(path);
  const [record] = run.tests;
  assert.equal(run.ok, true, JSON.stringify(record.result.errors));
  const output = join(directory, "run");
  const report = await buildReport(output, { config: parseReportConfig({ report: { interpreters: [{ use: modulePath("@openuji/journey-report-android") }] } }) });
  assert.equal(report.tests[0].data.length, 3);

  for (const contentType of ["application/xml", "image/png"]) {
    const name = record.files.find((file) => file.contentType === contentType)!.name;
    const copies = record.files.filter((file) => file.name === name);
    assert.equal(copies.length, 2);
    assert.notEqual(copies[0].href, copies[1].href);
    const [first, second] = await Promise.all(copies.map((file) => readFile(join(output, file.href))));
    assert.notDeepEqual(first, second);
  }
  for (const data of report.tests[0].data) {
    const derived: AndroidAccessibilityReport = JSON.parse(await readFile(join(output, data.href), "utf8"));
    const owner = data.observer === "two" ? "second" : "first";
    const owned = record.plan.operations.filter((op) => op.segment === owner).map((op) => op.id);
    assert.ok(owned.length > 0);
    const metric = record.observers.find((output) => output.id === data.observer)!.measurements[0];
    assert.equal(metric.status, "available");
    assert.deepEqual(metric.scope.operationIds, owned);
    assert.deepEqual(derived.items.filter((item) => item.status === "checked").map((item) => item.operationId), owned);
    assert.ok(derived.items.every((item) => owned.includes(item.operationId) || item.status === "not-applicable"));
  }
});
