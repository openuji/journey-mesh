import assert from "node:assert/strict";
import test from "node:test";
import { arrayOf, contract, plainObject } from "@openuji/journey-plugin";
import { createRuntimeObservable } from "../src/runtime-observable.js";

const parseStrings = arrayOf((value, label) => {
  if (typeof value !== "string") throw new Error(`${label} must be a string`);
  return value;
}, "values");
const topic = contract<{ values: readonly string[] }>("test/runtime", (value) => {
  const item = plainObject(value, "test/runtime");
  return Object.freeze({ values: parseStrings(item.values) });
});

test("delivery is awaited, scoped, immutable, and independent of caller-owned values", async () => {
  const observable = createRuntimeObservable(1000);
  const events: string[] = [];
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  observable.source.subscribe(topic, async (event) => {
    assert.equal(event.source, "services.example");
    assert.ok(Object.isFrozen(event) && Object.isFrozen(event.value.values));
    assert.match(event.timestamp, /^\d{4}-/);
    events.push(event.value.values[0]); await pending; events.push("captured");
  }, { name: "capture" });
  const value = { values: ["original"] };
  const delivery = observable.publisher("services.example").publish(topic, value);
  value.values[0] = "changed";
  await Promise.resolve();
  assert.deepEqual(events, ["original"]);
  release(); await delivery; events.push("resource-released");
  assert.deepEqual(events, ["original", "captured", "resource-released"]);
  assert.equal(Object.isFrozen(value), false);
  observable.close();
});

test("a failed or timed-out subscriber cannot prevent other captures or producer cleanup", async () => {
  const observable = createRuntimeObservable(1000);
  let captured = false;
  observable.source.subscribe(topic, () => { throw new Error("collector failed"); }, { name: "broken" });
  observable.source.subscribe(topic, () => new Promise<void>(() => {}), { name: "stuck", timeoutMs: 10 });
  observable.source.subscribe(topic, () => { captured = true; }, { name: "healthy" });
  await observable.publisher("service").publish(topic, { values: [] });
  assert.equal(captured, true);
  assert.deepEqual(observable.failures.map((failure) => failure.observer).sort(), ["broken", "stuck"]);
  assert.match(observable.failures.find((failure) => failure.observer === "stuck")!.message, /exceeded 10ms$/);
  observable.close();
});

test("the owner's deadline caps a subscriber that asks for longer, and is the default when it asks for nothing", async () => {
  const observable = createRuntimeObservable(20);
  const started = Date.now();
  observable.source.subscribe(topic, () => new Promise<void>(() => {}), { name: "greedy", timeoutMs: 3_600_000 });
  observable.source.subscribe(topic, () => new Promise<void>(() => {}), { name: "silent" });
  await observable.publisher("service").publish(topic, { values: [] });
  assert.ok(Date.now() - started < 1000, "disposal is never held past the owner's deadline");
  const messages = Object.fromEntries(observable.failures.map((failure) => [failure.observer, failure.message]));
  assert.match(messages.greedy, /runtimeObserverTimeoutMs of 20ms/);
  assert.match(messages.silent, /exceeded 20ms$/);
  observable.close();
  for (const invalid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) assert.throws(() => createRuntimeObservable(invalid), /positive/);
});

test("observers receive a frozen subscribe-only source, never the publisher factory or close", () => {
  const observable = createRuntimeObservable(1000);
  assert.deepEqual(Object.keys(observable.source), ["subscribe"]);
  assert.ok(Object.isFrozen(observable.source));
  assert.equal("publisher" in observable.source, false);
  assert.equal("close" in observable.source, false);
  observable.close();
});

test("subscriptions detach and never leak across observable instances or a closed run", async () => {
  const first = createRuntimeObservable(1000);
  const second = createRuntimeObservable(1000);
  let calls = 0;
  const remove = first.source.subscribe(topic, () => { calls++; }, { name: "first" });
  await second.publisher("second").publish(topic, { values: [] });
  await first.publisher("first").publish(topic, { values: [] });
  remove(); await first.publisher("first").publish(topic, { values: [] });
  first.close(); await first.publisher("first").publish(topic, { values: [] });
  assert.equal(calls, 1);
  assert.throws(() => first.source.subscribe(topic, () => {}, { name: "late" }), /closed/);
  second.close();
});

test("timed-out subscriptions are disabled and concurrent publications never overlap callbacks", async () => {
  const observable = createRuntimeObservable(20);
  let calls = 0;
  let aborted = false;
  observable.source.subscribe(topic, (_event, signal) => {
    calls++;
    signal.addEventListener("abort", () => { aborted = true; }, { once: true });
    return new Promise(() => {});
  }, { name: "uncooperative" });
  const publisher = observable.publisher("functional-plugin");
  await Promise.all([publisher.publish(topic, { values: ["first"] }), publisher.publish(topic, { values: ["concurrent"] })]);
  await publisher.publish(topic, { values: ["later"] });
  assert.equal(calls, 1);
  assert.equal(aborted, true);
  assert.equal(observable.failures.length, 1);
  observable.close();
});

test("scoped revocation aborts active delivery and releases publishers without waiting for its timeout", async () => {
  const observable = createRuntimeObservable(60_000);
  const scoped = observable.scopedSource();
  let entered!: () => void;
  const started = new Promise<void>((done) => { entered = done; });
  let signal!: AbortSignal;
  scoped.source.subscribe(topic, (_event, deliverySignal) => {
    signal = deliverySignal; entered(); return new Promise(() => {});
  }, { name: "revocable" });
  const pending = observable.publisher("plugin").publish(topic, { values: [] });
  await started;
  scoped.revoke();
  await pending;
  assert.equal(signal.aborted, true);
  assert.deepEqual(observable.failures, []);
  assert.throws(() => scoped.source.subscribe(topic, () => {}, { name: "late" }), /revoked/);
  observable.close();
});

test("ordinary delivery failures revoke the callback's signal and prevent later invocations", async () => {
  const observable = createRuntimeObservable(1000);
  const failure = new Error("capture failed");
  let signal!: AbortSignal;
  let calls = 0;
  observable.source.subscribe(topic, (_event, current) => {
    signal = current; calls++; throw failure;
  }, { name: "broken" });
  await observable.publisher("plugin").publish(topic, { values: [] });
  assert.equal(signal.aborted, true);
  assert.equal(signal.reason, failure);
  await observable.publisher("plugin").publish(topic, { values: [] });
  assert.equal(calls, 1);
  observable.close();
});

test("successful deliveries use separate cancellation scopes without retaining signals from prior events", async () => {
  const observable = createRuntimeObservable(1000);
  const signals: AbortSignal[] = [];
  observable.source.subscribe(topic, (_event, signal) => { signals.push(signal); }, { name: "healthy" });
  const publisher = observable.publisher("plugin");
  await publisher.publish(topic, { values: ["first"] });
  await publisher.publish(topic, { values: ["second"] });
  assert.equal(signals.length, 2);
  assert.notEqual(signals[0], signals[1]);
  observable.close();
});
