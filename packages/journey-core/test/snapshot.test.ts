import assert from "node:assert/strict";
import test from "node:test";
import { assertJsonValue, immutableSnapshot, jsonSnapshot } from "../src/index.js";

test("immutableSnapshot detaches, deeply freezes plain JSON values, and omits undefined object keys", () => {
  const input = {
    name: "example",
    count: 3,
    enabled: true,
    empty: null,
    omitted: undefined,
    nested: Object.assign(Object.create(null) as Record<string, unknown>, { items: [1, "two", { deep: true, absent: undefined }] })
  };
  const copy = immutableSnapshot(input);
  input.name = "mutated";
  (input.nested.items as unknown[]).push("extra");

  assert.deepEqual(copy, {
    name: "example",
    count: 3,
    enabled: true,
    empty: null,
    nested: { items: [1, "two", { deep: true }] }
  });
  assert.equal("omitted" in copy, false);
  assert.equal(Object.isFrozen(copy), true);
  assert.equal(Object.isFrozen(copy.nested), true);
  assert.equal(Object.isFrozen((copy.nested as { items: unknown[] }).items), true);
  assert.equal(Object.isFrozen((copy.nested as { items: unknown[] }).items[2]), true);
  assert.doesNotThrow(() => assertJsonValue(copy));
});

test("jsonSnapshot handles shared non-cyclic references without false circular errors", () => {
  const shared = { id: "shared" };
  const copy = jsonSnapshot({ a: shared, b: [shared, shared] });
  assert.deepEqual(copy, { a: { id: "shared" }, b: [{ id: "shared" }, { id: "shared" }] });
});

test("jsonSnapshot rejects non-JSON primitives, non-finite numbers, and undefined outside object keys", () => {
  assert.throws(() => jsonSnapshot(undefined, "top"), /top is not JSON-serializable \(undefined\)/);
  assert.throws(() => jsonSnapshot([1, undefined], "list"), /list\[1\] is not JSON-serializable \(undefined\)/);
  // Sparse array hole
  // eslint-disable-next-line no-sparse-arrays
  assert.throws(() => jsonSnapshot([1, , 3], "sparse"), /sparse\[1\] is not JSON-serializable \(undefined\)/);
  assert.throws(() => jsonSnapshot(Number.NaN, "metric"), /metric must be a finite number/);
  assert.throws(() => jsonSnapshot(Number.POSITIVE_INFINITY, "metric"), /metric must be a finite number/);
  assert.throws(() => jsonSnapshot(Number.NEGATIVE_INFINITY, "metric"), /metric must be a finite number/);
  assert.throws(() => jsonSnapshot(1n, "big"), /big is not JSON-serializable \(bigint\)/);
  assert.throws(() => jsonSnapshot(Symbol("s"), "sym"), /sym is not JSON-serializable \(symbol\)/);
  assert.throws(() => jsonSnapshot(() => {}, "fn"), /fn is not JSON-serializable \(function\)/);
});

test("jsonSnapshot rejects non-plain objects, accessors, symbol keys, and circular references", () => {
  class Custom { value = 1; }
  assert.throws(() => jsonSnapshot(new Map([["a", 1]])), /not a plain JSON object \(Map\)/);
  assert.throws(() => jsonSnapshot(new Set([1])), /not a plain JSON object \(Set\)/);
  assert.throws(() => jsonSnapshot(new Date()), /not a plain JSON object \(Date\)/);
  assert.throws(() => jsonSnapshot(/abc/), /not a plain JSON object \(RegExp\)/);
  assert.throws(() => jsonSnapshot(new Uint8Array([1, 2])), /not a plain JSON object \(Uint8Array\)/);
  assert.throws(() => jsonSnapshot(new Custom()), /not a plain JSON object \(Custom\)/);

  const withGetter = Object.defineProperty({}, "secret", { enumerable: true, get: () => "computed" });
  assert.throws(() => jsonSnapshot(withGetter, "obj"), /obj\.secret uses an accessor property/);

  const withSymbolKey = { [Symbol("k")]: 1 };
  assert.throws(() => jsonSnapshot(withSymbolKey, "obj"), /obj contains symbol-keyed properties/);

  const cyclic: Record<string, unknown> = { ok: true };
  cyclic.self = cyclic;
  assert.throws(() => jsonSnapshot(cyclic, "root"), /root\.self contains a circular reference/);

  const cyclicArray: unknown[] = [];
  cyclicArray.push(cyclicArray);
  assert.throws(() => jsonSnapshot(cyclicArray, "arr"), /arr\[0\] contains a circular reference/);
});
