import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { characterize } from "./characterization-scenario.js";

test("observer output and evidence writes match the recorded characterization", async () => {
  const expected: unknown = JSON.parse(await readFile(new URL("fixtures/characterization.json", import.meta.url), "utf8"));
  assert.deepEqual(await characterize(), expected);
});
