import assert from "node:assert/strict";
import test from "node:test";
import type { JourneyPlan } from "@openuji/journey-execution-model";
import { routedExecutor, runJourney, type JourneyExecutor } from "../src/index.js";

const plan: JourneyPlan = {
  id: "session-check",
  operations: [{
    id: "op-1",
    sequence: 0,
    kind: "state",
    actorId: "actor",
    touchpointId: "web",
    entry: { id: "entry", stateId: "state-1" },
    state: { id: "state-1" },
    surface: { id: "surface-1" },
    target: {
      expectedMatchCount: 1,
      bindings: [],
      observation: { stateId: "state-1", surfaceId: "surface-1", expectedMatchCount: 1, bindings: [] }
    }
  }]
};

const inputModes = [{ id: "default" }];

test("runJourney rejects malformed sessions returned by executor.createSession()", async () => {
  const missingMethod: JourneyExecutor = {
    name: "broken-executor",
    createSession: () => ({ start() {}, openEntry() {} } as never)
  };
  const res1 = await runJourney({ plan, executor: missingMethod, inputModes });
  assert.equal(res1.ok, false);
  assert.match(res1.errors[0]!.message, /broken-executor session is missing required method assertState\(\)/);

  const badClose: JourneyExecutor = {
    name: "bad-close-executor",
    createSession: () => ({
      start() {}, openEntry() {}, assertState() {}, performTransition() {}, recordControlFlow() {},
      close: "not-a-function"
    } as never)
  };
  const res2 = await runJourney({ plan, executor: badClose, inputModes });
  assert.equal(res2.ok, false);
  assert.match(res2.errors[0]!.message, /bad-close-executor session close property must be a function/);

  const nullSession: JourneyExecutor = {
    name: "null-executor",
    createSession: () => null as never
  };
  const res3 = await runJourney({ plan, executor: nullSession, inputModes });
  assert.equal(res3.ok, false);
  assert.match(res3.errors[0]!.message, /null-executor createSession\(\) must return an object/);
});

test("routedExecutor rejects malformed child sessions before starting execution", async () => {
  const brokenChild: JourneyExecutor = {
    name: "broken-child",
    createSession: () => ({ start() {}, openEntry() {}, assertState() {} } as never)
  };
  const res = await runJourney({
    plan,
    executor: routedExecutor(() => brokenChild),
    inputModes
  });
  assert.equal(res.ok, false);
  assert.match(res.errors[0]!.message, /broken-child session is missing required method performTransition\(\)/);
});
