import assert from "node:assert/strict";
import test from "node:test";
import { acquirePool } from "../src/pool.js";

test("partial acquisition releases earlier members in reverse and preserves both failures", async () => {
  const released: string[] = [];
  await assert.rejects(acquirePool({ one: 1, two: 2, three: 3 }, async (name) => {
    if (name === "three") throw new Error("boot failed");
    return name;
  }, async (name) => {
    released.push(name);
    if (name === "two") throw new Error("shutdown failed");
  }, () => ({ outputs: {} }), 100), /boot failed.*shutdown failed/);
  assert.deepEqual(released, ["two", "one"]);
});

test("repeated releases share one bounded reverse disposal", async () => {
  const released: string[] = [];
  const pool = await acquirePool({ one: 1, two: 2 }, async (name) => name, async (name) => {
    released.push(name);
    if (name === "two") await new Promise(() => {});
  }, (devices) => ({ outputs: { devices } }), 40);
  const release = pool.release();
  assert.equal(pool.release(), release);
  await assert.rejects(release, /two.*timeout/);
  assert.deepEqual(released, ["two", "one"]);
});
