import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { characterize } from "./characterization-scenario.js";

for (const platform of ["android", "ios"] as const) {
  test(`${platform} executor, queries, plugins and server lifecycle match the recorded characterization`, async () => {
    const expected: unknown = JSON.parse(await readFile(new URL(`fixtures/characterization-${platform}.json`, import.meta.url), "utf8"));
    assert.deepEqual(await characterize(platform), expected);
  });
}
