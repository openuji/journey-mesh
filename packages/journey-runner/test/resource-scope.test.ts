import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { withAcquisitionScope, withResourceScope, type ResourceOwner, type ResourceScope, type ResourceScopeSettlement } from "../src/index.js";

const abortListeners = (signal: AbortSignal) => getEventListeners(signal, "abort").length;
const messages = (settlement: ResourceScopeSettlement<unknown>) =>
  settlement.disposition.kind === "unknown" ? settlement.disposition.errors.map((error) => error.message) : [];

test("disposals run once, in reverse registration order across acquire and defer", async () => {
  const calls: string[] = [];
  const settlement = await withResourceScope({}, async (scope) => {
    scope.defer("teardown", () => { calls.push("teardown"); });
    const browser = await scope.acquire("browser", () => "browser", (resource) => { calls.push(`dispose:${resource}`); });
    scope.defer("close", () => { calls.push("close"); });
    return browser;
  });
  assert.equal(settlement.value, "browser");
  assert.deepEqual(calls, ["close", "dispose:browser", "teardown"]);
  assert.deepEqual(settlement.cleanupErrors, []);
  assert.deepEqual(settlement.disposition, { kind: "released" });
});

test("a failing or hanging disposal is bounded, never skips later ones, and leaves disposition unknown", async () => {
  const calls: string[] = [];
  const settlement = await withResourceScope({ cleanupTimeoutMs: 20 }, async (scope) => {
    scope.defer("first", () => { calls.push("first"); });
    scope.defer("failing", () => { throw new Error("close failed"); });
    scope.defer("hanging", () => new Promise<void>(() => {}));
  });
  assert.deepEqual(calls, ["first"]);
  assert.deepEqual(settlement.cleanupErrors.map((error) => error.message), ["hanging exceeded its 20ms timeout", "close failed"]);
  assert.deepEqual(messages(settlement), ["hanging exceeded its 20ms timeout", "close failed"]);
  assert.ok(Object.isFrozen(settlement.cleanupErrors[0]));
  assert.ok(Object.isFrozen(settlement.disposition));
});

test("nothing is allocated or run after cancellation, or once the scope closed", async () => {
  const controller = new AbortController();
  controller.abort(new Error("cancelled"));
  let allocations = 0;
  await withResourceScope({ signal: controller.signal }, async (scope) => {
    await assert.rejects(scope.acquire("session", () => { allocations++; }, () => {}), /cancelled/);
    await assert.rejects(scope.run("operation", () => { allocations++; }), /cancelled/);
  });
  let escaped!: ResourceScope;
  await withResourceScope({}, async (scope) => { escaped = scope; });
  await assert.rejects(escaped.acquire("late session", () => { allocations++; }, () => {}), /late session: its resource scope is closed/);
  await assert.rejects(escaped.run("late operation", () => { allocations++; }), /late operation: its resource scope is closed/);
  assert.equal(allocations, 0);
});

test("an acquisition pending at cancellation is disposed once it arrives within its window, and its disposal failure is surfaced", async () => {
  const controller = new AbortController();
  const disposed: string[] = [];
  let deliver!: (session: string) => void;
  const settlement = await withResourceScope({ signal: controller.signal, cleanupTimeoutMs: 1_000 }, async (scope) => {
    const pending = scope.acquire("session", () => new Promise<string>((done) => { deliver = done; }), (session) => {
      disposed.push(session);
      throw new Error("session close failed");
    });
    controller.abort(new Error("cancelled"));
    await assert.rejects(pending, /cancelled/);
    assert.equal(abortListeners(controller.signal), 0);
    setTimeout(() => deliver("session-1"), 10);
  });
  assert.deepEqual(disposed, ["session-1"]);
  assert.deepEqual(settlement.cleanupErrors.map((error) => error.message), ["session close failed"]);
  assert.equal(settlement.disposition.kind, "unknown");
});

test("an acquisition that outlives its window leaves disposition unknown and is still disposed when it arrives", async () => {
  const disposed: string[] = [];
  let deliver!: (device: string) => void;
  const settlement = await withResourceScope({ cleanupTimeoutMs: 20 }, async (scope) => {
    void scope.acquire("device", () => new Promise<string>((done) => { deliver = done; }), (device) => { disposed.push(device); });
  });
  assert.deepEqual(messages(settlement), ["device exceeded its 20ms timeout"]);
  assert.deepEqual(disposed, []);
  deliver("device-1");
  await new Promise<void>((done) => setImmediate(done));
  assert.deepEqual(disposed, ["device-1"], "late settlement is compensated but never clears the unknown disposition");
});

test("work is abandoned only when cancellation stops the wait while it runs", async () => {
  const settled = await withResourceScope({}, async (scope) => {
    assert.equal(await scope.run("finished", () => "done"), "done");
    await assert.rejects(scope.run("failed", () => { throw new Error("broken"); }), /broken/);
  });
  assert.deepEqual(settled.disposition, { kind: "released" });

  const controller = new AbortController();
  const settlement = await withResourceScope({ signal: controller.signal }, async (scope) => {
    const running = scope.run("hanging", () => new Promise<never>(() => {}));
    await Promise.resolve();
    controller.abort(new Error("cancelled"));
    await assert.rejects(running, /cancelled/);
    await assert.rejects(scope.run("never started", () => "late"), /cancelled/);
    assert.equal(abortListeners(controller.signal), 0);
  });
  assert.deepEqual(messages(settlement), ["Resource disposal is unknown after cancellation abandoned: hanging"]);
});

test("a disposal registered after close began is compensated at once and never reported as released", async () => {
  const disposed: string[] = [];
  let escaped!: ResourceScope;
  const settlement = await withResourceScope({}, async (scope) => {
    escaped = scope;
    scope.defer("first", () => {
      escaped.defer("late", () => { disposed.push("late"); });
      disposed.push("first");
    });
  });
  assert.deepEqual([...disposed].sort(), ["first", "late"]);
  assert.deepEqual(messages(settlement), ["late was registered after its resource scope closed"]);
});

test("a failing body still closes the scope and is rethrown together with cleanup failures", async () => {
  const calls: string[] = [];
  await assert.rejects(withResourceScope({}, async (scope) => {
    scope.defer("close", () => { calls.push("close"); });
    throw new Error("body failed");
  }), (error: unknown) => error instanceof Error && error.message === "body failed");
  await assert.rejects(withResourceScope({}, async (scope) => {
    scope.defer("close", () => { throw new Error("close failed"); });
    throw new Error("body failed");
  }), (error: unknown) => error instanceof AggregateError && error.message === "body failed; cleanup failed: close failed");
  assert.deepEqual(calls, ["close"]);
});

test("an acquisition scope keeps what it acquired on success and accepts nothing more", async () => {
  const disposed: string[] = [];
  let escaped!: ResourceOwner;
  const value = await withAcquisitionScope({}, async (owner) => {
    escaped = owner;
    await owner.acquire("first", () => "first", (resource) => { disposed.push(resource); });
    return owner.acquire("second", () => "second", (resource) => { disposed.push(resource); });
  });
  assert.equal(value, "second");
  assert.deepEqual(disposed, []);
  await assert.rejects(escaped.acquire("late", () => "late", () => {}), /late: its resource scope is closed/);
});

test("a failing acquisition scope disposes in reverse and rethrows with cleanup failures", async () => {
  const disposed: string[] = [];
  await assert.rejects(withAcquisitionScope({}, async (owner) => {
    await owner.acquire("first", () => "first", (resource) => { disposed.push(resource); });
    await owner.acquire("second", () => "second", () => { disposed.push("second"); throw new Error("second release failed"); });
    throw new Error("third start failed");
  }), (error: unknown) => error instanceof AggregateError && error.message === "third start failed; cleanup failed: second release failed");
  assert.deepEqual(disposed, ["second", "first"]);
});

test("a cancelled acquisition scope still disposes a start that settles within its window", async () => {
  const controller = new AbortController();
  const disposed: string[] = [];
  await assert.rejects(withAcquisitionScope({ signal: controller.signal, cleanupTimeoutMs: 1_000 }, async (owner) => {
    const pending = owner.acquire("slow", () => new Promise<string>((done) => setTimeout(() => done("slow"), 10)), (resource) => { disposed.push(resource); });
    controller.abort(new Error("cancelled"));
    return pending;
  }), /cancelled/);
  assert.deepEqual(disposed, ["slow"]);
});
