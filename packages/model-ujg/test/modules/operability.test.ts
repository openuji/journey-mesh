// Operability: which declared materializations apply to a transition, where it is taken from.
import assert from "node:assert/strict";
import test from "node:test";

import { matchingMaterializations, operabilityDirection, type MaterializationQuery, type ModelMaterialization, type OperabilityModel } from "../../src/modules/operability.js";
import { byId } from "../support/records.js";

const declared = (id: string, transition: string, more: Partial<ModelMaterialization> = {}): ModelMaterialization => ({ id, transition, modality: "keyboard", steps: [], ...more });
const { forward, backward } = operabilityDirection;
const model: OperabilityModel = {
  materializations: byId(
    declared("press", "go"), declared("press-in-menu", "go", { sourceState: "menu" }),
    declared("next", "border", { direction: forward }), declared("next-in-menu", "border", { direction: forward, sourceState: "menu" }), declared("previous", "border", { direction: backward })
  ),
  materializationSteps: byId(), moveKinds: byId()
};
const matching = (transition: string, { direction, sourceStates = [] }: Partial<MaterializationQuery> = {}) => matchingMaterializations(model, transition, { direction, sourceStates }).map(({ id }) => id);

test("a materialization applies to its own transition, in its own direction", () => {
  assert.deepEqual([matching("go"), matching("border", { direction: "forward" }), matching("border", { direction: "backward" }), matching("other")], [["press"], ["next"], ["previous"], []]);
  assert.deepEqual([matching("border"), matching("go", { direction: "forward" })], [[], []], "a missing or foreign direction matches nothing");
});

test("a source-specific materialization applies only where its State is known to be active", () => {
  const within = (...sourceStates: string[]) => [matching("go", { sourceStates }), matching("border", { direction: "forward", sourceStates })];
  assert.deepEqual(within("home", "menu"), [["press", "press-in-menu"], ["next", "next-in-menu"]]);
  for (const elsewhere of [[], ["home"]]) assert.deepEqual(within(...elsewhere), [["press"], ["next"]]);
});
