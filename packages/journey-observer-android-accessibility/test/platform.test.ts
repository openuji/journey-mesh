import assert from "node:assert/strict";
import test from "node:test";

import { androidPlatform } from "../src/index.js";

// Capture, journal, abort and strict behaviour is shared and tested in journey-observer-native-accessibility;
// the Android output end to end is pinned by characterization.test.ts.

test("the executor name in the evidence entry matches the Appium executor", async () => {
  const { appiumExecutorName } = await import("@openuji/journey-executor-appium/observation");
  assert.equal(androidPlatform.executorName, appiumExecutorName);
});
