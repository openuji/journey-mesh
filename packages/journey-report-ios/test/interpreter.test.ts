import assert from "node:assert/strict";
import test from "node:test";
import type { TestRecord } from "@openuji/journey-run-record";
import { journeyMeshInterpreter } from "../src/index.js";

// Report building is shared and tested in journey-report-native-accessibility.
test("the iOS interpreter reports ios-accessibility journals under iOS names with iOS limits", async () => {
  const output = { id: "a11y", kind: "ios-accessibility", measurements: [], errors: [], evidence: { reportId: "a11y", createdAt: "now", strict: false, journal: [] } };
  const result = { runId: "run", plan: { id: "plan" }, executions: [], assessments: [], evidence: { executions: [] } };
  const unread = async (): Promise<never> => { throw new Error("The interpreter must not read evidence files"); };
  const { data } = await journeyMeshInterpreter.interpret({ test: { result } as unknown as TestRecord, output, read: unread, readJson: unread, excludedPhaseIds: [] }, undefined);
  assert.equal(journeyMeshInterpreter.kind, "ios-accessibility");
  assert.deepEqual(data?.map(({ name, format, label }) => [name, format, label]), [["ios-accessibility.json", "journey-mesh/ios-accessibility", "iOS accessibility report"]]);
  assert.match(JSON.stringify(data?.[0]?.value), /VoiceOver behavior and WCAG conformance are not established/);
});
