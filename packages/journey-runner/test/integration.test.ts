import assert from "node:assert/strict";
import test from "node:test";
import {
  routedExecutor,
  runJourney,
  type JourneyExecutor,
  type JourneyPlan,
  type JourneyPlanOperation,
  type StatePlanOperation,
  type TransitionPlanOperation
} from "../src/index.js";

const vertex = Object.freeze({ id: "urn:test:state", type: "State" as const });
const surface = Object.freeze({ id: "urn:test:surface" });
const base = Object.freeze({
  actorId: "urn:test:actor",
  touchpointId: "urn:test:touchpoint",
  entry: Object.freeze({ id: "urn:test:entry", stateId: vertex.id }),
  entryBinding: Object.freeze({ id: "urn:test:binding", value: "opaque-entry" })
});
const state: StatePlanOperation = {
  ...base,
  id: "state",
  sequence: 0,
  kind: "state",
  state: vertex,
  surface,
  target: {
    expectedMatchCount: 0,
    bindings: [],
    observation: { stateId: vertex.id, surfaceId: surface.id, expectedMatchCount: 0, bindings: [] }
  }
};
const modality = Object.freeze({ id: "urn:test:activate" });
const modalityProfile = Object.freeze({ id: "urn:test:profile", modalities: Object.freeze([modality]) });
const transition: TransitionPlanOperation = {
  ...base,
  id: "transition",
  sequence: 1,
  kind: "transition",
  transition: { id: "urn:test:transition", from: vertex.id, to: vertex.id },
  from: vertex,
  to: vertex,
  surface,
  activation: {
    transitionId: "urn:test:transition",
    eventId: "urn:test:event",
    from: vertex,
    to: vertex,
    surfaceId: surface.id,
    requiredInputModalityProfiles: [modalityProfile],
    bindings: []
  },
  effects: [{ id: "urn:test:effect", producedRefs: [], consumedRefs: [], produced: [], consumed: [] }]
};

function plan(...operations: JourneyPlanOperation[]): JourneyPlan {
  return Object.freeze({ id: "urn:test:plan", operations: Object.freeze(operations) });
}

test("runner owns operation order, effects, immutable evidence, and cleanup", async () => {
  const calls: string[] = [];
  const executor: JourneyExecutor = {
    name: "test-executor",
    createSession() {
      return {
        start() { calls.push("start"); },
        openEntry() { calls.push("entry"); },
        assertState() { calls.push("state"); },
        performTransition(_operation, decision) { calls.push(`transition:${decision?.modality.id}`); },
        recordControlFlow() { calls.push("control"); },
        close({ executionFailed }) { calls.push(`close:${executionFailed}`); }
      };
    }
  };
  const result = await runJourney({
    runId: "run",
    plan: plan(state, transition),
    profiles: [{ id: "profile", selectInputModality: () => ({ profileId: "profile", inputModalityProfile: modalityProfile, modality }) }],
    executor,
    environment: { verifyEffect: ({ effect }) => { calls.push(`effect:${effect.id}`); } }
  });
  assert.equal(result.ok, true);
  assert.deepEqual(calls, ["start", "entry", "state", `transition:${modality.id}`, "effect:urn:test:effect", "close:false"]);
  assert.ok(Object.isFrozen(result.evidence.executions));
  assert.ok(Object.isFrozen(result.evidence.executions[0]!.operations));
  assert.equal(result.evidence.executions[0]!.operations[1]!.executor?.name, "test-executor");
});

test("runner preserves operation and cleanup failures without mutable flags", async () => {
  const result = await runJourney({
    plan: plan(state),
    profiles: [{ id: "profile" }],
    executor: {
      name: "failing",
      createSession: () => ({
        start() {}, openEntry() {}, assertState() { throw new Error("operation failed"); },
        performTransition() {}, recordControlFlow() {}, close() { throw new Error("cleanup failed"); }
      })
    }
  });
  assert.equal(result.ok, false);
  assert.match(result.errors[0]!.message, /operation failed.*cleanup failed/s);
  assert.equal(result.executions[0]!.outcome.kind, "failed");
});

test("routed executors allocate only used children and close them in reverse order", async () => {
  const calls: string[] = [];
  const child = (name: string): JourneyExecutor => ({
    name,
    createSession: () => ({
      start() { calls.push(`start:${name}`); }, openEntry() {}, assertState() { calls.push(`state:${name}`); },
      performTransition() {}, recordControlFlow() {}, close() { calls.push(`close:${name}`); }
    })
  });
  const first = child("first"), second = child("second"), unused = child("unused");
  const firstState = { ...state, id: "first", touchpointId: "first" };
  const secondState = { ...state, id: "second", touchpointId: "second", sequence: 1 };
  const executor = routedExecutor((operation) => operation.touchpointId === "first" ? first : operation.touchpointId === "second" ? second : unused);
  const result = await runJourney({ plan: plan(firstState, secondState), profiles: [{ id: "profile" }], executor });
  assert.equal(result.ok, true);
  assert.deepEqual(calls, ["start:first", "start:second", "state:first", "state:second", "close:second", "close:first"]);
});

test("failing or hanging journey observers never abort execution or suppress later observers", async () => {
  const seen: string[] = [];
  let executed = 0;
  const result = await runJourney({
    plan: plan(state),
    profiles: [{ id: "profile" }],
    observerTimeoutMs: 30,
    observers: [
      {
        name: "broken",
        onRunStarted() { throw new Error("run-start crash"); },
        onExecutionStarted() { throw new Error("exec-start crash"); },
        onExecutionCompleted() { return new Promise(() => {}); },
        onRunCompleted() { throw new Error("run-complete crash"); }
      },
      {
        name: "healthy",
        onRunStarted() { seen.push("run-started"); },
        onExecutionStarted() { seen.push("execution-started"); },
        onExecutionCompleted() { seen.push("execution-completed"); },
        onRunCompleted() { seen.push("run-completed"); }
      }
    ],
    executor: {
      name: "ok-executor",
      createSession: () => ({
        start() {}, openEntry() {}, assertState() { executed++; },
        performTransition() {}, recordControlFlow() {}, close() {}
      })
    }
  });
  assert.equal(result.ok, true);
  assert.equal(executed, 1);
  assert.deepEqual(seen, ["run-started", "execution-started", "execution-completed", "run-completed"]);
  assert.equal(result.observerErrors?.length, 4);
  assert.match(result.observerErrors![0]!.message, /broken \(onRunStarted\): run-start crash/);
  assert.match(result.observerErrors![1]!.message, /broken \(onExecutionStarted\): exec-start crash/);
  assert.match(result.observerErrors![2]!.message, /broken \(onExecutionCompleted\) exceeded its 30ms timeout/);
  assert.match(result.observerErrors![3]!.message, /broken \(onRunCompleted\): run-complete crash/);
});

test("hanging progress sinks, cleanup phases, and profile assessment respect deadlines and cancellation", async () => {
  const started = Date.now();
  const cleanupResult = await runJourney({
    plan: plan(state),
    profiles: [{ id: "profile" }],
    progressTimeoutMs: 25,
    cleanupTimeoutMs: 30,
    progress: [{ publish() { return new Promise(() => {}); } }],
    environment: { teardown() { return new Promise(() => {}); } },
    executor: {
      name: "hanging-close",
      createSession: () => ({
        start() {}, openEntry() {}, assertState() {},
        performTransition() {}, recordControlFlow() {},
        close() { return new Promise(() => {}); }
      })
    }
  });
  assert.ok(Date.now() - started < 5_000);
  assert.equal(cleanupResult.ok, false);
  assert.match(cleanupResult.errors[0]!.message, /Executor cleanup exceeded its 30ms timeout/);
  assert.match(cleanupResult.errors[0]!.message, /Environment teardown exceeded its 30ms timeout/);

  const controller = new AbortController();
  const assessPromise = runJourney({
    plan: plan(state),
    signal: controller.signal,
    profiles: [{ id: "slow", appliesTo() { return new Promise(() => {}); } }],
    executor: {
      name: "unused",
      createSession: () => { throw new Error("must not start"); }
    }
  });
  setTimeout(() => controller.abort(new Error("Assessment cancelled")), 20);
  const aborted = await assessPromise;
  assert.equal(aborted.ok, false);
  assert.equal(aborted.assessments[0]?.kind, "failed");
  assert.match(aborted.errors[0]!.message, /Assessment cancelled/);
});
