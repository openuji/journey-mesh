import assert from "node:assert/strict";
import test from "node:test";
import type { MaterializationOnlyTransitionPlanOperation } from "@openuji/journey-runner";
import { validateAppiumOperation } from "../src/index.js";
import { touchTapInputModalityId, validateAppiumIosOperation } from "../src/ios.js";
import { transition } from "./native-harness.js";

/** The harness transition without its Command, performed only through a declared touch materialization. */
const { surface: _surface, activation: _activation, ...declared } = transition;
const withoutCommand: MaterializationOnlyTransitionPlanOperation = {
  ...declared,
  materializations: [{ id: "urn:material:tap", transitionId: "username", modality: { id: touchTapInputModalityId }, steps: [{ id: "urn:step:tap", kind: "activation" }] }]
};

test("Appium preflight rejects a transition without a Command activation", () => {
  assert.throws(() => validateAppiumOperation(withoutCommand), { message: "Transition username: Appium does not perform transitions without a Command activation" });
  assert.throws(() => validateAppiumIosOperation(withoutCommand), { message: "Transition username: Appium iOS does not perform transitions without a Command activation" });
});
