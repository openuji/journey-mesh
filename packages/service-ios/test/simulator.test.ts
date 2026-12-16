import assert from "node:assert/strict";
import test from "node:test";
import { journeyMeshPlugin as managed } from "../src/simulator/plugin.js";
import { journeyMeshPlugin as external } from "../src/external.js";

test("managed and supplied devices satisfy the same input contract and identical structureInputs", async () => {
  assert.equal(managed.outputs!.devices.id, external.outputs!.devices.id);
  const options = { simulator: "local-sim", deviceType: "iPhone 17", runtime: "26.4", locale: "en-US" };
  const ctx = { env: { IOS_UDID: "SIM-UDID-1234" } } as never;
  const managedInputs = managed.structureInputs!(await managed.parse(options, ctx));
  const externalInputs = external.structureInputs!(await external.parse(options, ctx));
  assert.deepEqual(managedInputs, externalInputs, "switching local simulator to CI external simulator preserves materialisation");
  assert.doesNotMatch(JSON.stringify(externalInputs), /SIM-UDID-1234|local-sim/);
  const changed = managed.structureInputs!(await managed.parse({ ...options, deviceType: "iPhone SE" }, ctx));
  assert.notDeepEqual(managedInputs, changed);
});
