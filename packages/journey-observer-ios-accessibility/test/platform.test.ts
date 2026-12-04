import assert from "node:assert/strict";
import test from "node:test";
import { checkIosHierarchy, iosPlatform, parseIosHierarchy, redactIosHierarchy } from "../src/index.js";

// Capture, journal, abort and strict behaviour is shared and tested in journey-observer-native-accessibility;
// the iOS output end to end is pinned by characterization.test.ts.

test("iOS hierarchy redacts secure text fields and checks 44x44 pt targets and labels", () => {
  const raw = `<AppiumAUT>
    <XCUIElementTypeApplication type="XCUIElementTypeApplication" name="Nextcloud" visible="true" enabled="true" x="0" y="0" width="393" height="852">
      <XCUIElementTypeSecureTextField type="XCUIElementTypeSecureTextField" name="Password" label="SecretLabel" value="super-secret" visible="true" enabled="true" x="20" y="200" width="353" height="44"/>
      <XCUIElementTypeButton type="XCUIElementTypeButton" name="" label="" visible="true" enabled="true" x="20" y="300" width="32" height="32"/>
      <XCUIElementTypeButton type="XCUIElementTypeButton" name="login" label="Log in" visible="true" enabled="true" x="20" y="400" width="353" height="50"/>
    </XCUIElementTypeApplication>
  </AppiumAUT>`;
  const redacted = redactIosHierarchy(raw);
  assert.doesNotMatch(redacted, /super-secret|SecretLabel/);
  const nodes = parseIosHierarchy(raw);
  const checks = checkIosHierarchy(nodes, { scale: 3, platformVersion: "26.2" });
  assert.deepEqual(
    checks.map((check) => [check.rule, check.status]),
    [
      ["actionable-label", "unassessed"],
      ["touch-target-size", "passed"],
      ["actionable-label", "finding"],
      ["touch-target-size", "finding"],
      ["actionable-label", "passed"],
      ["touch-target-size", "passed"]
    ]
  );
});

test("the executor name in the evidence entry matches the Appium iOS executor", async () => {
  const { appiumIosExecutorName } = await import("@openuji/journey-executor-appium/observation");
  assert.equal(iosPlatform.executorName, appiumIosExecutorName);
});
