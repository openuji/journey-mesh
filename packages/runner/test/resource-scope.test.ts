import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { withAcquisitionScope, withResourceScope, type JourneyDiagnosticDelivery, type LateCompensationFailure, type ResourceOwner, type ResourceScope, type ResourceScopeSettlement } from "../src/index.js";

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
  assert.equal(settlement.kind === "completed" && settlement.value, "browser");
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
  let markStarted!: () => void;
  const started = new Promise<void>((done) => { markStarted = done; });
  const settlement = await withResourceScope({ signal: controller.signal, cleanupTimeoutMs: 1_000 }, async (scope) => {
    const pending = scope.acquire("session", () => new Promise<string>((done) => { deliver = done; markStarted(); }), (session) => {
      disposed.push(session);
      throw new Error("session close failed");
    });
    await started;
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

test("a failing body still closes the scope and is returned with its cleanup failures and disposition", async () => {
  const calls: string[] = [];
  const released = await withResourceScope({}, async (scope) => {
    scope.defer("close", () => { calls.push("close"); });
    throw new Error("body failed");
  });
  assert.equal(released.kind === "failed" && (released.error as Error).message, "body failed");
  assert.deepEqual(released.disposition, { kind: "released" });
  const failedClose = await withResourceScope({}, async (scope) => {
    scope.defer("close", () => { throw new Error("close failed"); });
    throw new Error("body failed");
  });
  assert.equal(failedClose.kind === "failed" && (failedClose.error as Error).message, "body failed");
  assert.deepEqual(failedClose.cleanupErrors.map((error) => error.message), ["close failed"]);
  assert.deepEqual(messages(failedClose), ["close failed"]);
  assert.deepEqual(calls, ["close"]);
});

test("a failing body whose disposal outlives its window keeps both the failure and the unknown disposition", async () => {
  const settlement = await withResourceScope({ cleanupTimeoutMs: 20 }, async (scope) => {
    scope.defer("hanging", () => new Promise<void>(() => {}));
    throw new Error("body failed");
  });
  assert.equal(settlement.kind, "failed");
  assert.deepEqual(messages(settlement), ["hanging exceeded its 20ms timeout"]);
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
  let markStarted!: () => void;
  const started = new Promise<void>((done) => { markStarted = done; });
  await assert.rejects(withAcquisitionScope({ signal: controller.signal, cleanupTimeoutMs: 1_000 }, async (owner) => {
    const pending = owner.acquire("slow", () => new Promise<string>((done) => {
      markStarted();
      setTimeout(() => done("slow"), 10);
    }), (resource) => { disposed.push(resource); });
    await started;
    controller.abort(new Error("cancelled"));
    return pending;
  }), /cancelled/);
  assert.deepEqual(disposed, ["slow"]);
});

test("synchronous body throws still dispose in both resource and acquisition scopes", async () => {
  const disposed: string[] = [];
  const resource = await withResourceScope({}, ((scope) => {
    scope.defer("resource", () => { disposed.push("resource"); });
    throw new Error("sync resource throw");
  }) as (scope: ResourceScope) => Promise<void>);
  assert.equal(resource.kind === "failed" && (resource.error as Error).message, "sync resource throw");

  await assert.rejects(withAcquisitionScope({}, ((owner) => {
    owner.defer("acquisition", () => { disposed.push("acquisition"); });
    throw new Error("sync acquisition throw");
  }) as (owner: ResourceOwner) => Promise<void>), /sync acquisition throw/);

  assert.deepEqual(disposed, ["resource", "acquisition"]);
});

test("handover refuses pending acquisitions and cancellation, disposing acquired resources", async () => {
  const disposed: string[] = [];
  let deliver!: (resource: string) => void;
  await assert.rejects(withAcquisitionScope({ cleanupTimeoutMs: 25 }, async (owner) => {
    await owner.acquire("ready", () => "ready", (resource) => { disposed.push(resource); });
    void owner.acquire("pending", () => new Promise<string>((done) => { deliver = done; }), (resource) => { disposed.push(resource); });
    return "early";
  }), /Ownership cannot pass while acquisitions are pending: pending/);
  assert.deepEqual(disposed, ["ready"]);
  deliver("late-pending");
  await new Promise<void>((done) => setImmediate(done));
  assert.deepEqual(disposed, ["ready", "late-pending"]);

  const controller = new AbortController();
  const cancelledDisposed: string[] = [];
  await assert.rejects(withAcquisitionScope({ signal: controller.signal }, async (owner) => {
    await owner.acquire("acquired", () => "acquired", (resource) => { cancelledDisposed.push(resource); });
    controller.abort(new Error("cancelled before handover"));
    return "ignored";
  }), /cancelled before handover/);
  assert.deepEqual(cancelledDisposed, ["acquired"]);
});

test("an acquisition that rejects after cancellation abandoned its wait leaves disposition unknown", async () => {
  const controller = new AbortController();
  let fail!: (error: Error) => void;
  let markStarted!: () => void;
  const started = new Promise<void>((done) => { markStarted = done; });
  const settlement = await withResourceScope({ signal: controller.signal, cleanupTimeoutMs: 1_000 }, async (scope) => {
    const pending = scope.acquire("service", () => new Promise<string>((_done, reject) => { fail = reject; markStarted(); }), () => {});
    await started;
    controller.abort(new Error("cancelled"));
    await assert.rejects(pending, /cancelled/);
    setTimeout(() => fail(new Error("remote start broke")), 10);
  });
  assert.equal(settlement.cleanupErrors.length, 0);
  assert.equal(settlement.disposition.kind, "unknown");
  assert.equal(settlement.disposition.errors[0]?.name, "LateAcquisitionError");
  assert.match(settlement.disposition.errors[0]?.message ?? "", /remote start broke/);

  const awaited = await withResourceScope({}, async (scope) => {
    await assert.rejects(scope.acquire("awaited", () => Promise.reject(new Error("expected failure")), () => {}), /expected failure/);
  });
  assert.deepEqual(awaited.disposition, { kind: "released" });
});

test("diagnostic delivery during a disposal step pauses that step's cleanup window", async () => {
  let pause: (<T>(work: () => Promise<T> | T) => Promise<T>) = async (work) => work();
  const diagnosticDelivery: JourneyDiagnosticDelivery = {
    async duringExecution(withoutBudget, work) {
      const previous = pause;
      pause = withoutBudget;
      try { return await work(); }
      finally { pause = previous; }
    }
  };
  let released = false;
  const settlement = await withResourceScope({ cleanupTimeoutMs: 40, diagnosticDelivery }, async (scope) => {
    scope.defer("service", async () => {
      await pause(() => new Promise<void>((done) => setTimeout(done, 90)));
      released = true;
    });
  });
  assert.equal(released, true);
  assert.deepEqual(settlement.cleanupErrors, []);
  assert.deepEqual(settlement.disposition, { kind: "released" });
});

test("synchronous abort right after acquire() prevents allocation from starting and leaves disposition released", async () => {
  const controller = new AbortController();
  let allocations = 0;
  let disposals = 0;
  const settlement = await withResourceScope({ signal: controller.signal }, async (scope) => {
    const pending = scope.acquire("session", () => {
      allocations++;
      return "session-1";
    }, () => { disposals++; });
    controller.abort(new Error("cancelled before microtask"));
    await assert.rejects(pending, /cancelled before microtask/);
  });
  assert.equal(allocations, 0);
  assert.equal(disposals, 0);
  assert.deepEqual(settlement.cleanupErrors, []);
  assert.deepEqual(settlement.disposition, { kind: "released" });
});

test("late compensation failures from defer() and post-window acquire() remain observable without mutating settlements", async () => {
  const failures: LateCompensationFailure[] = [];
  let escaped!: ResourceScope;
  let deliver!: (device: string) => void;
  const settlement = await withResourceScope({
    cleanupTimeoutMs: 20,
    onLateCompensationError(failure) { failures.push(failure); }
  }, async (scope) => {
    escaped = scope;
    void scope.acquire(
      "late-device",
      () => new Promise<string>((done) => { deliver = done; }),
      () => { throw new Error("late device release failed"); }
    );
  });
  const snapshotBefore = JSON.stringify(settlement);
  assert.equal(settlement.disposition.kind, "unknown");

  escaped.defer("late-throw", () => { throw new Error("late defer exploded"); });
  escaped.defer("late-hang", () => new Promise<void>(() => {}));
  deliver("device-1");

  for (let waited = 0; waited < 1_000 && failures.length < 3; waited += 10) {
    await new Promise<void>((done) => setTimeout(done, 10));
  }
  assert.equal(JSON.stringify(settlement), snapshotBefore, "original settlement snapshot remains immutable");
  assert.deepEqual(
    failures.map((item) => [item.label, item.error.message]).sort(([a], [b]) => a.localeCompare(b)),
    [
      ["late-device", "late device release failed"],
      ["late-hang", "late-hang exceeded its 20ms timeout"],
      ["late-throw", "late defer exploded"]
    ]
  );
  assert.ok(Object.isFrozen(failures[0]));
  assert.ok(Object.isFrozen(failures[0]!.error));
});
