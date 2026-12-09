import assert from "node:assert/strict";
import test from "node:test";
import type { TransitionPlanOperation } from "@openuji/journey-runner";
import { runJourney } from "@openuji/journey-runner";
import { validateAppiumOperation } from "../src/index.js";
import { touchTapInputModalityId, validateAppiumIosOperation } from "../src/ios.js";
import { nativePlatforms, NativeSession, transition } from "./native-harness.js";

const { observation: _observation, ...unobservedBase } = transition;

/** An interactive transition without declared observation bindings. */
const unobservedInteractive: TransitionPlanOperation = {
  ...unobservedBase,
  interaction: {
    kind: "input",
    requiredInputModalityProfiles: [],
    materializations: [{ id: "urn:material:tap", transitionId: "username", modality: { id: touchTapInputModalityId }, steps: [{ id: "urn:step:tap", kind: "activation" }] }]
  }
};

/** A no-input transition without declared observation bindings. */
const unobservedNoInput: TransitionPlanOperation = {
  ...unobservedBase,
  interaction: { kind: "none" }
};

test("Appium preflight rejects interactive transitions without an observable native target", () => {
  assert.throws(() => validateAppiumOperation(unobservedInteractive), { message: "Transition username: Appium requires an observable native target to perform interactive transitions" });
  assert.throws(() => validateAppiumIosOperation(unobservedInteractive), { message: "Transition username: Appium iOS requires an observable native target to perform interactive transitions" });
});

test("Appium permits generic no-input transitions without observation", async () => {
  assert.doesNotThrow(() => validateAppiumOperation(unobservedNoInput));
  assert.doesNotThrow(() => validateAppiumIosOperation(unobservedNoInput));
  for (const platform of nativePlatforms) {
    const seen: string[] = [];
    const session = new NativeSession();
    const result = await runJourney({
      plan: { id: "no-input-unobserved", operations: [unobservedNoInput] },
      inputModes: [{ id: "mode" }],
      executor: platform.executor(session, { executionObservers: [{ name: "stages", observeOperation(obs) { seen.push(obs.stage); } }] })
    });
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.deepEqual(seen, ["transition-completed"]);
    assert.ok(!session.calls.some((call) => /tap|type/.test(call)));
  }
});
