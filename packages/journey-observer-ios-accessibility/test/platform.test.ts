import assert from "node:assert/strict";
import test from "node:test";
import { appiumIosExecutorName } from "@openuji/journey-executor-appium/observation";
import { checkIosHierarchy, iosAccessibilityObserver, iosPlatform, parseIosHierarchy, redactIosHierarchy } from "../src/index.js";

// Capture, journal, abort, strict and output behaviour is shared and tested in journey-observer-native-accessibility.
const raw = `<AppiumAUT>
    <XCUIElementTypeApplication type="XCUIElementTypeApplication" name="Nextcloud" visible="true" enabled="true" x="0" y="0" width="393" height="852">
      <XCUIElementTypeSecureTextField type="XCUIElementTypeSecureTextField" name="Password" label="SecretLabel" value="super-secret" visible="true" enabled="true" x="20" y="200" width="353" height="44"/>
      <XCUIElementTypeButton type="XCUIElementTypeButton" name="" label="" visible="true" enabled="true" x="20" y="300" width="32" height="32"/>
      <XCUIElementTypeButton type="XCUIElementTypeButton" name="login" label="Log in" visible="true" enabled="true" x="20" y="400" width="353" height="50"/>
    </XCUIElementTypeApplication>
  </AppiumAUT>`;
const checks = [["actionable-label", "unassessed"], ["touch-target-size", "passed"], ["actionable-label", "finding"], ["touch-target-size", "finding"],
  ["actionable-label", "passed"], ["touch-target-size", "passed"]];

test("iOS hierarchy redacts secure text fields and checks 44x44 pt targets and labels", () => {
  assert.doesNotMatch(redactIosHierarchy(raw), /super-secret|SecretLabel/);
  assert.deepEqual(checkIosHierarchy(parseIosHierarchy(raw), { scale: 3, platformVersion: "26.2" }).map((check) => [check.rule, check.status]), checks);
});

test("the iOS observer is the shared native observer with iOS's identity and hierarchy rules", async () => {
  assert.deepEqual(iosPlatform, { id: "ios", label: "iOS", typeName: "Ios", executorName: appiumIosExecutorName });
  const observer = iosAccessibilityObserver({ reportId: "a11y", screenshots: false, async writeArtifact({ name }) { return { href: name }; } });
  const operation = { id: "state", sequence: 0, kind: "state" as const, actorId: "actor", touchpointId: "device", entry: { id: "entry", stateId: "state" }, state: { id: "state" }, surface: { id: "surface" }, target: { bindings: [], expectedMatchCount: 0, observation: { bindings: [], stateId: "state", surfaceId: "surface", expectedMatchCount: 0 } } };
  const execution = { runId: "run", executionId: "execution", inputMode: { id: "touch" }, plan: { id: "plan", operations: [operation] } };
  await observer.observeOperation({ stage: "state-asserted", execution, operation, expectedMatchCount: 0, targets: [], session: { source: async () => raw, deviceMetrics: async () => ({ scale: 3, platformVersion: "26.2" }), screenshot: async () => "" } });
  const fact = observer.evidence[0];
  assert.equal(observer.name, "@openuji/journey-observer-ios-accessibility");
  assert.deepEqual(fact?.kind === "operation-observed" && fact.evidence.checks.map((check) => [check.rule, check.status]), checks);
});
