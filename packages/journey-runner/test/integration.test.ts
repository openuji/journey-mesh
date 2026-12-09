import assert from "node:assert/strict";
import test from "node:test";
import {
  createObserverQuarantine,
  dispatchObservers,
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
const inputModalityProfile = Object.freeze({ id: "urn:test:profile", modalities: Object.freeze([modality]) });
const transition: TransitionPlanOperation = {
  ...base,
  id: "transition",
  sequence: 1,
  kind: "transition",
  transition: { id: "urn:test:transition", from: vertex.id, to: vertex.id },
  from: vertex,
  to: vertex,
  interaction: {
    kind: "input",
    requiredInputModalityProfiles: [inputModalityProfile],
    materializations: []
  },
  observation: {
    surface,
    event: { id: "urn:test:event" },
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
        close() { calls.push("close"); }
      };
    }
  };
  const result = await runJourney({
    runId: "run",
    plan: plan(state, transition),
    inputModes: [{ id: "inputMode", selectInputModality: () => ({ inputModeId: "inputMode", inputModalityProfile, modality }) }],
    executor,
    environment: { verifyEffect: ({ effect }) => { calls.push(`effect:${effect.id}`); } }
  });
  assert.equal(result.ok, true);
  assert.deepEqual(calls, ["start", "entry", "state", `transition:${modality.id}`, "effect:urn:test:effect", "close"]);
  assert.ok(Object.isFrozen(result.evidence.executions));
  assert.ok(Object.isFrozen(result.evidence.executions[0]!.operations));
  assert.equal(result.evidence.executions[0]!.operations[1]!.executor?.name, "test-executor");
});

test("a plan with modeled effects never starts without an environment that verifies them", async () => {
  let sessions = 0;
  const executor: JourneyExecutor = {
    name: "never-started",
    createSession() {
      sessions++;
      return { start() {}, openEntry() {}, assertState() {}, performTransition() {}, recordControlFlow() {}, close() {} };
    }
  };
  const inputModes = [{ id: "inputMode", selectInputModality: () => ({ inputModeId: "inputMode", inputModalityProfile, modality }) }];
  for (const environment of [undefined, {}, { setup() {}, teardown() {} }]) {
    await assert.rejects(
      runJourney({ plan: plan(state, transition), inputModes, executor, ...(environment ? { environment } : {}) }),
      /declares effects urn:test:effect but no environment verifies them/
    );
  }
  assert.equal(sessions, 0);
});

test("runner preserves operation and cleanup failures without mutable flags", async () => {
  const result = await runJourney({
    plan: plan(state),
    inputModes: [{ id: "inputMode" }],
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
  const result = await runJourney({ plan: plan(firstState, secondState), inputModes: [{ id: "inputMode" }], executor });
  assert.equal(result.ok, true);
  assert.deepEqual(calls, ["start:first", "start:second", "state:first", "state:second", "close:second", "close:first"]);
});

test("failing or hanging journey observers never abort execution or suppress later observers", async () => {
  const seen: string[] = [];
  let executed = 0;
  const result = await runJourney({
    plan: plan(state),
    inputModes: [{ id: "inputMode" }],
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
  // Ordinary throws keep the observer active, while a timeout disables it for subsequent hooks (skipping onRunCompleted).
  assert.equal(result.observerErrors?.length, 3);
  assert.match(result.observerErrors![0]!.message, /broken \(onRunStarted\): run-start crash/);
  assert.match(result.observerErrors![1]!.message, /broken \(onExecutionStarted\): exec-start crash/);
  assert.match(result.observerErrors![2]!.message, /broken \(onExecutionCompleted\) exceeded its 30ms timeout/);
});

test("an executor observer abandoned in one input mode is quarantined for the run and never invoked while its call still runs", async () => {
  let invocations = 0;
  let active = 0;
  let maxActive = 0;
  let resumeFirst!: () => void;
  const firstResumes = new Promise<void>((resolve) => { resumeFirst = resolve; });
  const observer = {
    name: "slow",
    async observeOperation() {
      invocations++;
      maxActive = Math.max(maxActive, ++active);
      try { await firstResumes; } finally { active--; }
    }
  };
  const sessions: string[] = [];
  const executor: JourneyExecutor = {
    name: "observing",
    createSession({ context }) {
      return {
        start() { sessions.push(context.inputMode.id); },
        openEntry() {},
        async assertState() {
          await dispatchObservers([observer], (item) => item.observeOperation(), {
            ...context.observerDispatch, hook: "observeOperation:state-asserted"
          });
        },
        performTransition() {},
        recordControlFlow() {},
        // The first input mode's abandoned call resumes only after the second input mode has started and observed.
        close() { if (context.inputMode.id === "second") resumeFirst(); }
      };
    }
  };
  const quarantine = createObserverQuarantine();
  const result = await runJourney({
    plan: plan(state), inputModes: [{ id: "first" }, { id: "second" }], executor, observerTimeoutMs: 20, observerQuarantine: quarantine
  });
  assert.deepEqual(sessions, ["first", "second"]);
  assert.deepEqual(result.executions.map((execution) => execution.outcome.kind), ["passed", "passed"]);
  assert.equal(invocations, 1, "a quarantined observer must not be invoked by a later input mode's session");
  assert.equal(maxActive, 1);
  assert.equal(quarantine.has(observer), true);
  assert.equal(result.observerErrors?.length, 1);
  assert.match(result.observerErrors![0]!.message, /slow \(observeOperation:state-asserted\) exceeded its 20ms timeout/);
  await quarantine.settled(observer);
  assert.equal(active, 0);
});

test("hanging progress sinks, cleanup phases, and input mode assessment respect deadlines and cancellation", async () => {
  const started = Date.now();
  const cleanupResult = await runJourney({
    plan: plan(state),
    inputModes: [{ id: "inputMode" }],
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
    inputModes: [{ id: "slow", appliesTo() { return new Promise(() => {}); } }],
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

test("functional budget pauses during observer and progress hooks so observer timeouts exceeding executionTimeoutMs do not fail functional execution", async () => {
  let hangingCalls = 0;
  let progressCalls = 0;
  const result = await runJourney({
    plan: plan(state),
    inputModes: [{ id: "first" }, { id: "second" }],
    executionTimeoutMs: 60,
    observerTimeoutMs: 110,
    progressTimeoutMs: 30,
    observers: [{
      name: "slow-observer",
      onExecutionStarted() {
        hangingCalls++;
        return new Promise(() => {});
      }
    }],
    progress: [{
      publish() {
        progressCalls++;
        return new Promise(() => {});
      }
    }],
    executor: {
      name: "fast-executor",
      createSession: () => ({
        start() {}, openEntry() {}, assertState() {},
        performTransition() {}, recordControlFlow() {}, close() {}
      })
    }
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(hangingCalls, 1, "timed-out observer should be circuit-broken after its first timeout");
  assert.equal(progressCalls, 1, "timed-out progress sink should be disabled after its first timeout");
  assert.equal(result.observerErrors?.length, 1);
  assert.match(result.observerErrors![0]!.message, /slow-observer \(onExecutionStarted\) exceeded its 110ms timeout/);
});

test("already-aborted signal prevents execution, and functional timer stops before final runCompleted notifications", async () => {
  const preAborted = new AbortController();
  preAborted.abort(new Error("Already cancelled"));
  let started = 0;
  const aborted = await runJourney({
    plan: plan(state),
    inputModes: [{ id: "inputMode" }],
    signal: preAborted.signal,
    executionTimeoutMs: 5_000,
    executor: {
      name: "unused",
      createSession: () => { started++; throw new Error("must not create session"); }
    }
  });
  assert.equal(aborted.ok, false);
  assert.equal(started, 0);
  assert.match(aborted.errors[0]!.message, /Already cancelled/);

  const slowFinal = await runJourney({
    plan: plan(state),
    inputModes: [{ id: "inputMode" }],
    executionTimeoutMs: 40,
    observerTimeoutMs: 200,
    observers: [{
      name: "slow-final",
      async onRunCompleted() { await new Promise((resolve) => setTimeout(resolve, 70)); }
    }],
    executor: {
      name: "fast",
      createSession: () => ({
        start() {}, openEntry() {}, assertState() {},
        performTransition() {}, recordControlFlow() {}, close() {}
      })
    }
  });
  assert.equal(slowFinal.ok, true, JSON.stringify(slowFinal.errors));
  assert.deepEqual(slowFinal.observerErrors, []);
});

test("routed cleanup still closes remaining children when one hangs, and cleanup timeout quarantines subsequent input modes", async () => {
  const closed: string[] = [];
  let secondInputModeStarts = 0;
  const child = (name: string, hangClose: boolean): JourneyExecutor => ({
    name,
    createSession: () => ({
      start() { if (closed.length > 0) secondInputModeStarts++; },
      openEntry() {}, assertState() {}, performTransition() {}, recordControlFlow() {},
      close() {
        if (hangClose) return new Promise(() => {});
        closed.push(name);
      }
    })
  });
  const first = child("first", false);
  const second = child("second", true);
  const firstState = { ...state, id: "first", touchpointId: "first" };
  const secondState = { ...state, id: "second", touchpointId: "second", sequence: 1 };
  const executor = routedExecutor((operation) => operation.touchpointId === "first" ? first : second);
  const result = await runJourney({
    plan: plan(firstState, secondState),
    inputModes: [{ id: "input-mode-1" }, { id: "input-mode-2" }],
    cleanupTimeoutMs: 30,
    executor
  });
  assert.equal(result.ok, false);
  assert.deepEqual(closed, ["first"], "first child must still be closed after second child hangs");
  assert.equal(secondInputModeStarts, 0, "second input mode must be quarantined after first input mode cleanup timed out");
  assert.equal(result.executions.length, 2);
  assert.equal(result.executions[1]!.outcome.kind, "failed");
  if (result.executions[1]!.outcome.kind === "failed") {
    assert.equal(result.executions[1]!.outcome.error.name, "CleanupQuarantineError");
  }
});

for (const teardown of [false, true]) {
  test(`ordinary ${teardown ? "environment" : "executor"} cleanup failure has immutable unknown disposition`, async () => {
    let starts = 0;
    const result = await runJourney({
      plan: plan(state), inputModes: [{ id: "first" }, { id: "later" }],
      executor: { name: "cleanup-contract", createSession: () => ({
        start() { starts++; }, openEntry() {}, assertState() {}, performTransition() {}, recordControlFlow() {},
        close() { if (!teardown) throw new AggregateError([new Error("close failed")], "close failed"); }
      }) },
      environment: { teardown() { if (teardown) throw new Error("teardown failed"); } }
    });
    assert.equal(starts, 1);
    assert.equal(result.resourceDisposition.kind, "unknown");
    if (result.resourceDisposition.kind !== "unknown") assert.fail("cleanup must be unknown");
    assert.match(result.resourceDisposition.errors[0].message, /failed/);
    assert.ok(Object.isFrozen(result.resourceDisposition.errors[0]));
    assert.ok(Object.isFrozen(result.resourceDisposition.errors));
    assert.ok(Object.isFrozen(result.resourceDisposition));
    assert.equal(result.errors[1].name, "CleanupQuarantineError");
  });
}

test("observer revocation drains cooperative commands and isolates ordinary failures", async () => {
  const errors: string[] = [];
  const seen: string[] = [];
  await dispatchObservers([{ name: "cooperative" }, { name: "later" }], (observer, guard) => {
    seen.push(observer.name);
    if (observer.name === "later") return;
    // Deliberately neither await nor catch this command: the guard owns its settlement.
    void guard.track(new Promise<void>((_resolve, reject) => {
      guard.signal!.addEventListener("abort", () => reject(new Error("command cancelled")), { once: true });
    }));
    throw new Error("capture failed");
  }, { hook: "capture", reportError: (error) => { errors.push(error.message); } });
  assert.deepEqual(seen, ["cooperative", "later"]);
  assert.deepEqual(errors, ["cooperative (capture): capture failed"]);
});

test("same-named routed children own complete independent cleanup windows before environment teardown", async () => {
  let secondEntered!: () => void;
  let releaseSecond!: () => void;
  const entered = new Promise<void>((done) => { secondEntered = done; });
  const secondClose = new Promise<void>((done) => { releaseSecond = done; });
  let teardown = false;
  const child = (close: () => Promise<void>): JourneyExecutor => ({ name: "same implementation", createSession: () => ({
    start() {}, openEntry() {}, assertState() {}, performTransition() {}, recordControlFlow() {}, close
  }) });
  const first = child(() => { secondEntered(); return secondClose; });
  const second = child(() => new Promise(() => {}));
  const pending = runJourney({ plan: plan(state, { ...state, id: "other" }), inputModes: [{ id: "default" }],
    cleanupTimeoutMs: 50, executor: routedExecutor((operation) => operation.id === "other" ? second : first),
    environment: { teardown() { teardown = true; } }
  });
  await entered;
  await new Promise<void>((done) => setImmediate(done));
  assert.equal(teardown, false, "the parent must not abandon its composite during a child's cleanup window");
  releaseSecond();
  const result = await pending;
  assert.equal(teardown, true);
  assert.equal(result.resourceDisposition.kind, "unknown");
});

test("nested routed cleanup accepts the maximum timer budget without multiplication or timer overflow", async () => {
  let closes = 0;
  const child = (): JourneyExecutor => ({ name: "same", createSession: () => ({
    start() {}, openEntry() {}, assertState() {}, performTransition() {}, recordControlFlow() {}, close() { closes++; }
  }) });
  const a = child(), b = child();
  const nested = routedExecutor((operation) => operation.id === "other" ? b : a);
  const result = await runJourney({ plan: plan(state, { ...state, id: "other" }), inputModes: [{ id: "default" }],
    executor: routedExecutor(() => nested), cleanupTimeoutMs: 2_147_483_647 });
  assert.equal(result.ok, true);
  assert.equal(closes, 2);
});

test("cancellation abandons an environment setup that ignores it: teardown still runs and later input modes are quarantined", async () => {
  const controller = new AbortController();
  const calls: string[] = [];
  let sessions = 0;
  const pending = runJourney({
    plan: plan(state),
    signal: controller.signal,
    inputModes: [{ id: "first" }, { id: "later" }],
    environment: {
      setup() { calls.push("setup"); return new Promise<void>(() => {}); },
      teardown() { calls.push("teardown"); }
    },
    executor: {
      name: "never-started",
      createSession() {
        sessions++;
        return { start() {}, openEntry() {}, assertState() {}, performTransition() {}, recordControlFlow() {} };
      }
    }
  });
  setTimeout(() => controller.abort(new Error("Run cancelled")), 20);
  const result = await pending;
  assert.deepEqual(calls, ["setup", "teardown"]);
  assert.equal(sessions, 0);
  assert.equal(result.ok, false);
  assert.equal(result.resourceDisposition.kind, "unknown");
  assert.match(JSON.stringify(result.resourceDisposition), /abandoned: environment setup/);
  assert.equal(result.executions.length, 2);
  const later = result.executions[1]!.outcome;
  assert.equal(later.kind === "failed" ? later.error.name : later.kind, "CleanupQuarantineError");
});

test("aborting during selectInputModality prevents performTransition from running", async () => {
  const controller = new AbortController();
  let performCalls = 0;
  const result = await runJourney({
    plan: plan(transition),
    signal: controller.signal,
    inputModes: [{
      id: "default",
      selectInputModality() {
        controller.abort(new Error("cancelled during modality selection"));
        return { inputModeId: "default", inputModalityProfile, modality };
      }
    }],
    environment: { verifyEffect() {} },
    executor: {
      name: "guarded",
      createSession() {
        return {
          start() {},
          openEntry() {},
          assertState() {},
          performTransition() { performCalls++; },
          recordControlFlow() {}
        };
      }
    }
  });
  assert.equal(performCalls, 0);
  assert.equal(result.ok, false);
  assert.equal(result.executions[0]?.outcome.kind, "failed");
});

test("unknown resource disposition cannot produce an overall passing result even when functional execution passes", async () => {
  let secondStarts = 0;
  const result = await runJourney({
    plan: plan(state),
    inputModes: [{ id: "first" }, { id: "second" }],
    environment: {
      setup(_context, resources) {
        resources.unconfirmed({ name: "UnconfirmedDisposal", message: "Remote resource may still exist" });
      }
    },
    executor: {
      name: "ok-executor",
      createSession({ context }) {
        return {
          start() { if (context.inputMode.id === "second") secondStarts++; },
          openEntry() {},
          assertState() {},
          performTransition() {},
          recordControlFlow() {},
          close() {}
        };
      }
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.resourceDisposition.kind, "unknown");
  assert.equal(result.executions[0]?.outcome.kind, "passed", "functional execution outcome stays distinct from disposal confirmation");
  assert.equal(result.executions[1]?.outcome.kind, "failed");
  assert.equal(secondStarts, 0);
  assert.deepEqual(result.errors.map((error) => error.name), ["UnconfirmedDisposal", "CleanupQuarantineError"]);
});

const declaredMaterialization = Object.freeze({
  id: "urn:test:materialization",
  transitionId: transition.transition.id,
  modality,
  steps: Object.freeze([Object.freeze({ id: "urn:test:step", kind: "activation" as const })])
});
const materializedTransition: TransitionPlanOperation = {
  ...transition,
  effects: [],
  interaction: {
    kind: "input",
    requiredInputModalityProfiles: [inputModalityProfile],
    materializations: [declaredMaterialization]
  }
};

function recordingExecutor(performed: unknown[]): JourneyExecutor {
  return {
    name: "recording",
    createSession: () => ({
      start() {}, openEntry() {}, assertState() {}, recordControlFlow() {}, close() {},
      performTransition(_operation, decision) { performed.push(decision); }
    })
  };
}

test("a modality selector cannot make an executor perform a materialization the transition does not declare", async () => {
  const performed: unknown[] = [];
  const invented = { ...declaredMaterialization, id: "urn:test:invented" };
  const result = await runJourney({
    plan: plan(materializedTransition),
    inputModes: [{ id: "inputMode", selectInputModality: () => ({ inputModeId: "inputMode", inputModalityProfile, modality, materialization: invented }) }],
    executor: recordingExecutor(performed)
  });
  assert.equal(result.ok, false);
  assert.match(result.errors[0]!.message, /TransitionMaterialization urn:test:invented, which the transition does not declare/);
  assert.deepEqual(performed, [], "the executor is never asked to perform an undeclared choice");
});

test("a modality selector that alters a declared materialization gets the declaration, never its copy", async () => {
  const performed: unknown[] = [];
  const altered = { ...declaredMaterialization, steps: [{ id: "urn:test:injected", kind: "shortcut" as const }] };
  const result = await runJourney({
    plan: plan(materializedTransition),
    inputModes: [{ id: "inputMode", selectInputModality: () => ({ inputModeId: "someone-else", inputModalityProfile, modality, materialization: altered }) }],
    executor: recordingExecutor(performed)
  });
  assert.equal(result.ok, true);
  assert.deepEqual(performed, [{ inputModeId: "inputMode", inputModalityProfile, modality, materialization: declaredMaterialization }]);
});

test("a modality selector cannot choose a modality the required InputModalityProfile does not declare", async () => {
  const performed: unknown[] = [];
  const result = await runJourney({
    plan: plan({ ...transition, effects: [] }),
    inputModes: [{ id: "inputMode", selectInputModality: () => ({ inputModeId: "inputMode", inputModalityProfile, modality: { id: "urn:test:invented-modality" } }) }],
    executor: recordingExecutor(performed)
  });
  assert.equal(result.ok, false);
  assert.match(result.errors[0]!.message, /modality urn:test:invented-modality, which InputModalityProfile urn:test:profile does not declare/);
  assert.deepEqual(performed, []);
});
