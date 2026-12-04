import assert from "node:assert/strict";
import test from "node:test";
import { appiumExecutorName } from "@openuji/journey-executor-appium/observation";
import { androidAccessibilityObserver, androidPlatform, checkAndroidHierarchy, parseAndroidHierarchy, redactAndroidHierarchy } from "../src/index.js";

// Capture, journal, abort, strict and output behaviour is shared and tested in journey-observer-native-accessibility.
const source = `<hierarchy>
  <android.widget.EditText password="true" text="super-secret" content-desc="SecretLabel" clickable="true" displayed="true" enabled="true" bounds="[0,0][1080,200]"/>
  <android.widget.Button text="" clickable="true" displayed="true" enabled="true" bounds="[0,300][90,390]"/>
  <android.widget.Button clickable="true" displayed="true" enabled="true" bounds="[0,500][1080,700]"><android.widget.TextView text="Log in"/></android.widget.Button>
  <android.widget.Button text="Later" clickable="true" bounds="[0,800][1080,1000]"/>
</hierarchy>`;
const checks = [["actionable-label", "unassessed"], ["touch-target-size", "passed"], ["actionable-label", "finding"], ["touch-target-size", "finding"],
  ["actionable-label", "passed"], ["touch-target-size", "passed"], ["actionable-label", "unassessed"], ["touch-target-size", "unassessed"]];

test("Android hierarchy redacts password nodes and checks 48x48 dp targets and labels of non-actionable groups", () => {
  assert.doesNotMatch(redactAndroidHierarchy(source), /super-secret|SecretLabel/);
  assert.deepEqual(checkAndroidHierarchy(parseAndroidHierarchy(source), { densityDpi: 320 }).map((check) => [check.rule, check.status]), checks);
  assert.throws(() => parseAndroidHierarchy("<!DOCTYPE x><hierarchy/>"), /document types or entities/);
  assert.throws(() => parseAndroidHierarchy("<root/>"), /hierarchy root/);
});

test("the Android observer is the shared native observer with Android's identity and hierarchy rules", async () => {
  assert.deepEqual(androidPlatform, { id: "android", label: "Android", typeName: "Android", executorName: appiumExecutorName });
  const observer = androidAccessibilityObserver({ reportId: "a11y", screenshots: false, async writeArtifact({ name }) { return { href: name }; } });
  const operation = { id: "state", sequence: 0, kind: "state" as const, actorId: "actor", touchpointId: "device", entry: { id: "entry", stateId: "state" }, state: { id: "state" }, surface: { id: "surface" }, target: { bindings: [], expectedMatchCount: 0, observation: { bindings: [], stateId: "state", surfaceId: "surface", expectedMatchCount: 0 } } };
  const execution = { runId: "run", executionId: "execution", inputMode: { id: "touch" }, plan: { id: "plan", operations: [operation] } };
  await observer.observeOperation({ stage: "state-asserted", execution, operation, expectedMatchCount: 0, targets: [], session: { source: async () => source, deviceMetrics: async () => ({ densityDpi: 320 }), screenshot: async () => "" } });
  const fact = observer.evidence[0];
  assert.equal(observer.name, "@openuji/journey-observer-android-accessibility");
  assert.deepEqual(fact?.kind === "operation-observed" && fact.evidence.checks.map((check) => [check.rule, check.status]), checks);
});
