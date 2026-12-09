import assert from "node:assert/strict";
import test from "node:test";
import { journeyMeshPlugin as managed } from "../src/simulator/plugin.js";
import { journeyMeshPlugin as external } from "../src/external.js";

test("managed and supplied devices satisfy the same input contract", () => {
  assert.equal(managed.outputs!.devices.id, external.outputs!.devices.id);
});
