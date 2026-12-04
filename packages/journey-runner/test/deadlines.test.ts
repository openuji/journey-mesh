import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { executionWork } from "../src/executors/execution-work.js";
import {
  abortable,
  createFunctionalBudget,
  maxTimeoutMs,
  runJourney,
  withDeadline,
  type JourneyExecutor,
  type JourneyPlan
} from "../src/index.js";

const emptyPlan: JourneyPlan = Object.freeze({ id: "urn:test:plan", operations: Object.freeze([]) });

const abortListeners = (signal: AbortSignal) => getEventListeners(signal, "abort").length;

test("the functional budget is measured on the monotonic clock, so wall-clock jumps neither extend nor exhaust it", async (t) => {
  let monotonic = 0;
  let wall = 1_700_000_000_000;
  t.mock.method(performance, "now", () => monotonic);
  t.mock.method(Date, "now", () => wall);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const advance = (ms: number, wallJumpMs = 0) => {
    monotonic += ms;
    wall += ms + wallJumpMs;
    t.mock.timers.tick(ms);
  };

  for (const wallJumpMs of [-3_600_000, 3_600_000]) {
    const budget = createFunctionalBudget({ timeoutMs: 100, label: "Budget" });
    advance(60, wallJumpMs);
    // Pausing and resuming recomputes the remaining budget from elapsed time.
    await budget.withoutBudget(() => {});
    advance(39);
    assert.equal(budget.signal?.aborted, false, `budget exhausted early after a ${wallJumpMs}ms wall-clock jump`);
    advance(1);
    assert.equal(budget.signal?.aborted, true, `budget extended by a ${wallJumpMs}ms wall-clock jump`);
    assert.equal((budget.signal?.reason as Error).name, "TimeoutError");
    budget.stop();
  }
});

test("runner deadlines reject values a timer cannot represent", async () => {
  for (const invalid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, maxTimeoutMs + 1]) {
    await assert.rejects(withDeadline(() => 1, { label: "Work", timeoutMs: invalid }),
      new RegExp(`Work timeout must be a positive number up to ${maxTimeoutMs}ms`));
    assert.throws(() => createFunctionalBudget({ timeoutMs: invalid, label: "Budget" }),
      new RegExp(`Budget timeout must be a positive number up to ${maxTimeoutMs}ms`));
  }
});

test("the maximum timer interval is accepted and does not fire early", async () => {
  // Real timers: an overflowing delay would fire after about 1ms.
  const budget = createFunctionalBudget({ timeoutMs: maxTimeoutMs, label: "Budget" });
  let deadlineSettled = false;
  const controller = new AbortController();
  const pending = withDeadline(() => new Promise<never>(() => {}), { label: "Work", timeoutMs: maxTimeoutMs, signal: controller.signal })
    .catch(() => { deadlineSettled = true; });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(budget.signal?.aborted, false);
  assert.equal(deadlineSettled, false);
  budget.stop();
  controller.abort();
  await pending;
});

test("runJourney validates every deadline before any progress event or executor session", async () => {
  let sessions = 0;
  const events: string[] = [];
  const executor: JourneyExecutor = {
    name: "counting",
    createSession() {
      sessions++;
      return { start() {}, openEntry() {}, assertState() {}, performTransition() {}, recordControlFlow() {}, close() {} };
    }
  };
  for (const option of ["executionTimeoutMs", "observerTimeoutMs", "cleanupTimeoutMs", "progressTimeoutMs"] as const) {
    await assert.rejects(
      runJourney({ plan: emptyPlan, profiles: [{ id: "profile" }], executor, progress: [{ publish(event) { events.push(event.type); } }], [option]: maxTimeoutMs + 1 }),
      /timeout must be a positive number up to/
    );
  }
  assert.equal(sessions, 0);
  assert.deepEqual(events, []);
});

test("abortable releases its abort listener when it settles, also when the work never does", async () => {
  const controller = new AbortController();
  assert.equal(await abortable(() => 1, controller.signal), 1);
  await assert.rejects(abortable(() => Promise.reject(new Error("broken")), controller.signal), /broken/);
  assert.equal(abortListeners(controller.signal), 0);

  const abandoned = abortable(() => new Promise<never>(() => {}), controller.signal);
  assert.equal(abortListeners(controller.signal), 1);
  controller.abort(new Error("stopped"));
  await assert.rejects(abandoned, /stopped/);
  assert.equal(abortListeners(controller.signal), 0);
});

test("execution work is abandoned only when cancellation stops the wait while it runs", async () => {
  const controller = new AbortController();
  const work = executionWork(controller.signal);
  assert.equal(await work.run("finished", () => "done"), "done");
  await assert.rejects(work.run("failed", () => { throw new Error("broken"); }), /broken/);
  assert.equal(abortListeners(controller.signal), 0);
  assert.deepEqual(work.disposition(), { kind: "released" });

  const running = work.run("hanging", () => new Promise<never>(() => {}));
  await Promise.resolve();
  controller.abort(new Error("cancelled"));
  await assert.rejects(running, /cancelled/);
  await assert.rejects(work.run("never started", () => "late"), /cancelled/);
  assert.equal(abortListeners(controller.signal), 0);
  const disposition = work.disposition();
  assert.equal(disposition.kind, "unknown");
  assert.deepEqual(disposition.kind === "unknown" ? disposition.errors.map((error) => error.message) : [],
    ["Resource disposal is unknown after cancellation abandoned: hanging"]);
});
