import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { JourneyInputAction } from "@journey-mesh/core";
import { runJourney, withResourceScope, type ResourceScopeSettlement } from "@journey-mesh/runner";
import { touchTapInputModalityId } from "../src/index.js";
import { NativeSession, nativePlatforms, plan, selecting, state, transition } from "./native-harness.js";

/** The body must complete: a scope whose body failed fails the test with the original error. */
async function completed<T>(settlement: Promise<ResourceScopeSettlement<T>>): Promise<ResourceScopeSettlement<T>> {
  const result = await settlement;
  if (result.kind === "failed") throw result.error;
  return result;
}

for (const platform of nativePlatforms) describe(platform.label, () => {
  const { label, udid } = platform;
  test("a covering platform prompt leaves the modeled state missing and receives no tap", async () => {
    const session = new NativeSession();
    const queries: string[] = [];
    session.findElements = async (query) => {
      queries.push(query);
      return query.includes(platform.prompt) ? [{ elementId: "prompt" }] : [];
    };
    const result = await runJourney({ plan: { ...plan, operations: [state] }, inputModes: [{ id: "inputMode" }], executor: platform.executor(session) });
    assert.equal(result.ok, false);
    assert.match(result.errors[0]!.message, /expected 1 matches, found 0/);
    assert.equal(queries.length, 1);
    assert.ok(!queries[0]!.includes(platform.prompt));
    assert.deepEqual(session.calls, [`activate:${platform.applicationId}`, "close"]);
  });

  test("cancelling at the end of attempted-action delivery prevents the device command", async () => {
    const controller = new AbortController();
    const session = new NativeSession();
    const events: JourneyInputAction[] = [];
    const result = await runJourney({ plan, inputModes: [selecting("touch")], signal: controller.signal,
      executor: platform.executor(session, { executionObservers: [{ name: "last", onAction(action) {
        events.push(action);
        if (action.status === "attempted") queueMicrotask(() => controller.abort(new Error("cancelled at attempt")));
      } }] })
    });
    await new Promise<void>((done) => setImmediate(done));
    assert.equal(result.ok, false);
    assert.deepEqual(session.calls, [`activate:${platform.applicationId}`, "find", "find", "close"]);
    assert.deepEqual(events.map((event) => event.status), ["attempted", "failed"]);
    assert.equal(events[1]!.error?.message, "cancelled at attempt");
  });

  test("cancellation during installation verification only closes the acquired session", async () => {
    const controller = new AbortController();
    const session = new NativeSession();
    const result = await runJourney({ plan, inputModes: [selecting("touch")], signal: controller.signal,
      executor: platform.executor(session, { verifyInstallation: async () => controller.abort(new Error("cancelled during verification")) })
    });
    assert.equal(result.ok, false);
    assert.deepEqual(session.calls, ["close"]);
  });

  test("stale modeled actions still fail without being retried, and the failed action names its gesture and error", async () => {
    const session = new NativeSession();
    const actions: unknown[] = [];
    let taps = 0;
    session.tap = async () => { taps++; throw Object.assign(new Error("Modeled target is stale"), { name: "stale element reference" }); };
    const touch = { id: "touch", modalities: [{ id: touchTapInputModalityId }] };
    const tapMaterialization = { id: "urn:material:tap", transitionId: "username", modality: touch.modalities[0]!, steps: [{ id: "urn:step:tap", kind: "activation" as const }] };
    const result = await runJourney({
      plan: { ...plan, operations: [{ ...transition, interaction: { kind: "input", requiredInputModalityProfiles: [touch], materializations: [tapMaterialization] } }] },
      inputModes: [{ id: "inputMode", selectInputModality: () => ({ inputModeId: "inputMode", inputModalityProfile: touch, modality: touch.modalities[0]!, materialization: tapMaterialization }) }],
      executor: platform.executor(session, { executionObservers: [{ name: "actions", onAction: (action) => { actions.push(action); } }] })
    });
    assert.equal(result.ok, false);
    assert.match(JSON.stringify(result.errors), /Modeled target is stale/);
    assert.equal(taps, 1);
    const { command, gesture, status, error } = actions.at(-1) as Record<string, unknown>;
    assert.deepEqual({ command, gesture, status, error }, { command: "activate", gesture: "tap", status: "failed", error: { name: "stale element reference", message: "Modeled target is stale" } });
  });

  test("an executor without a UDID, or with a shared device, is refused when constructed", () => {
    assert.throws(() => platform.executor(new NativeSession(), { devices: { touchpoint: { udid: "" } } }), /has no UDID/);
    assert.throws(() => platform.executor(new NativeSession(), { devices: { a: { udid: "same" }, b: { udid: "same" } } }), new RegExp(`its own ${label} device`));
  });

  test("a session close failure is reported as a cleanup error, once", async () => {
    const session = new NativeSession();
    session.closeError = new Error("session close failed");
    const result = await runJourney({ plan: { id: "close-failure", operations: [state] }, inputModes: [{ id: "inputMode" }], executor: platform.executor(session) });
    assert.equal(result.ok, false);
    assert.deepEqual(result.errors.map((error) => error.message), ["session close failed"]);
    assert.equal(result.resourceDisposition.kind, "unknown");
    assert.equal(session.calls.filter((call) => call === "close").length, 1);
  });

  test("a startup failure is reported once and not relabeled as cleanup failure", async () => {
    const result = await runJourney({
      plan,
      inputModes: [{ id: "startup-failure" }],
      executor: platform.executor(new NativeSession(), { async prepare() { throw new Error("Appium startup failed"); } })
    });
    assert.equal(result.ok, false);
    assert.deepEqual(result.errors.map((error) => error.message), ["Appium startup failed"]);
  });

  test("concurrent requests share one device session, and another actor cannot take the device", async () => {
    const sessions: NativeSession[] = [];
    const settlement = await completed(withResourceScope({}, async (resources) => {
      const execution = platform.executor(new NativeSession(), {
        sessionFactory: async () => {
          const session = new NativeSession();
          sessions.push(session);
          return session;
        }
      }).createSession({ resources, context: { runId: "run", executionId: "shared-session", inputMode: { id: "inputMode" }, plan } });
      await execution.start();
      await Promise.all([execution.openEntry(state), execution.openEntry(state)]);
      await assert.rejects(async () => execution.openEntry({ ...state, actorId: "another-actor" }), new RegExp(`${udid} is already allocated to another actor/touchpoint session`));
    }));
    assert.deepEqual(settlement.disposition, { kind: "released" });
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0]!.calls.filter((call) => call === "close").length, 1);
  });

  test("a session that arrives after its cleanup window is still closed, and disposition stays unknown", async () => {
    const controller = new AbortController();
    let deliver!: (session: never) => void;
    let closed = 0;
    const pending = new Promise<never>((done) => { deliver = done; });
    const result = await runJourney({
      plan: { id: "cancelled-plan", operations: [state] },
      inputModes: [{ id: "cancelled" }],
      signal: controller.signal,
      cleanupTimeoutMs: 20,
      executor: platform.executor(new NativeSession(), {
        sessionFactory() {
          controller.abort(new Error("Cancel session startup"));
          return pending;
        }
      })
    });
    assert.equal(result.ok, false);
    assert.match(JSON.stringify(result.resourceDisposition), new RegExp(`${label} session on ${udid} exceeded its 20ms timeout`));
    deliver({ async close() { closed++; } } as never);
    await new Promise<void>((done) => setImmediate(done));
    assert.equal(closed, 1);
  });

  test("native action observations retain commands when a later state assertion fails", async () => {
    const actions: JourneyInputAction[] = [];
    const failedState = { ...state, target: { ...state.target, expectedMatchCount: 0 } };
    const result = await runJourney({
      plan: { id: "action-observation", operations: [transition, failedState] },
      inputModes: [selecting("touch")],
      executor: platform.executor(new NativeSession(), { executionObservers: [{ name: "action-log", onAction(action) { actions.push(action); } }] })
    });
    assert.equal(result.ok, false);
    assert.deepEqual(actions.map((action) => action.status), ["attempted", "completed"]);
    assert.equal(actions[0]!.id, actions[1]!.id);
    assert.equal(actions[0]!.operationId, transition.id);
    assert.equal(Object.isFrozen(actions[0]), true);
    assert.doesNotMatch(JSON.stringify(actions), /alice/);
  });

  test("installation verification precedes modeled interaction and a mismatch closes the allocated session", async () => {
    const session = new NativeSession();
    let verified = 0;
    const result = await runJourney({
      plan,
      inputModes: [selecting("inputMode")],
      executor: platform.executor(session, {
        verifyInstallation: async ({ udid: verifiedUdid, execution }) => {
          verified++;
          assert.equal(verifiedUdid, udid);
          assert.equal(execution.inputMode.id, "inputMode");
          throw new Error("installed application mismatch");
        }
      })
    });
    assert.equal(result.ok, false);
    assert.equal(verified, 1);
    assert.deepEqual(session.calls, ["close"]);
    assert.match(JSON.stringify(result.errors), /installed application mismatch/);
  });

  test("a transition that needs no input modality and control flow are observed without device input", async () => {
    const seen: string[] = [];
    const session = new NativeSession();
    const passThrough = { ...transition, interaction: { kind: "none" as const } };
    const flow = { ...state, id: "flow", sequence: 2, kind: "control-flow" as const, transition: { id: "flow", from: "state", to: "state" } };
    const result = await runJourney({
      plan: { id: "unmodaled", operations: [passThrough, flow] }, inputModes: [{ id: "inputMode" }],
      executor: platform.executor(session, { executionObservers: [{ name: "stages", observeOperation(obs) { seen.push(obs.stage); } }] })
    });
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.deepEqual(seen, ["transition-completed", "control-flow-recorded"]);
    assert.ok(!session.calls.some((call) => /tap|type/.test(call)));
  });

  test("crashing or hanging observers never abort execution or suppress later observers", async () => {
    const seen: string[] = [];
    const result = await runJourney({
      plan: { id: "observer-isolation", operations: [state, transition] },
      inputModes: [selecting("touch")],
      observerTimeoutMs: 30,
      executor: platform.executor(new NativeSession(), {
        executionObservers: [
          {
            name: "broken",
            onExecutionStarted() { throw new Error("start failed"); },
            onAction() { throw new Error("action log failed"); },
            observeOperation(obs) {
              if (obs.stage === "state-asserted") throw new Error("capture failed");
              return new Promise(() => {});
            }
          },
          {
            name: "healthy",
            onExecutionStarted() { seen.push("started"); },
            onAction(action) { seen.push(`action:${action.status}`); },
            observeOperation(obs) { seen.push(`observe:${obs.stage}`); }
          }
        ]
      })
    });
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.deepEqual(seen, ["started", "observe:state-asserted", "observe:transition-ready", "action:attempted", "action:completed"]);
    // After timing out on transition-ready, the broken observer is disabled so onAction is skipped.
    assert.equal(result.observerErrors?.length, 3);
    assert.ok(result.observerErrors!.some((error) => /broken \(observeOperation:state-asserted\): capture failed/.test(error.message)));
    assert.ok(result.observerErrors!.some((error) => /broken \(observeOperation:transition-ready\) exceeded its 30ms timeout/.test(error.message)));
  });

  test("observation sessions are read-only, revoked on deferred resume, and stop execution on in-flight timeout", async () => {
    let releaseIdle!: () => void;
    const idleGate = new Promise<void>((resolve) => { releaseIdle = resolve; });
    let lateError: unknown;
    let invocations = 0;
    const session = new NativeSession();
    const secondState = { ...state, id: "state-2", sequence: 1 };
    const cleanResult = await runJourney({
      plan: { id: "appium-revocation", operations: [state, secondState] },
      inputModes: [{ id: "touch" }],
      observerTimeoutMs: 30,
      executor: platform.executor(session, {
        executionObservers: [
          {
            name: "mutating-observer",
            async observeOperation(obs) {
              if ("session" in obs) await obs.session.setValue("target", "injected");
            }
          },
          {
            name: "deferred-idle",
            async observeOperation(obs) {
              invocations++;
              if (!("session" in obs)) return;
              await idleGate;
              try { await obs.session.source(); }
              catch (error) { lateError = error; }
            }
          }
        ]
      })
    });
    releaseIdle();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(cleanResult.ok, true, JSON.stringify(cleanResult.errors));
    assert.equal(invocations, 1, "timed-out observer must be disabled for state-2");
    assert.equal(session.calls.some((call) => call.startsWith("type:")), false, "read-only facade must block mutating session.setValue");
    assert.equal(session.calls.includes("source"), false, "revoked observer must not call session.source");
    assert.ok(lateError instanceof Error && lateError.name === "ObservationRevokedError");
    assert.ok(cleanResult.observerErrors!.some((error) => /cannot invoke mutating Appium method setValue/.test(error.message)));

    // Active in-flight screenshot command during timeout taints the shared Appium session.
    let releaseScreenshot!: () => void;
    const screenshotGate = new Promise<string>((resolve) => { releaseScreenshot = () => resolve(""); });
    class SlowScreenshotSession extends NativeSession {
      override screenshot() { return screenshotGate; }
    }
    const tainted = await runJourney({
      plan: { id: "appium-tainted", operations: [state, secondState] },
      inputModes: [{ id: "touch" }],
      observerTimeoutMs: 30,
      executor: platform.executor(new SlowScreenshotSession(), {
        executionObservers: [{
          name: "stuck-native-screenshot",
          async observeOperation(obs) {
            if ("session" in obs) await obs.session.screenshot();
          }
        }]
      })
    });
    releaseScreenshot();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(tainted.ok, false);
    assert.equal(tainted.errors[0]!.name, "ObserverSessionIntegrityError");
    assert.equal(tainted.evidence.executions[0]!.operations.length, 1, "state-2 must not run on a tainted Appium session");
  });

  for (const completion of ["return", "throw", "cancel", "timeout"] as const) {
    test(`an observer ${completion} with a pending command stops session use and retains diagnostics`, async () => {
      const controller = new AbortController();
      let release!: () => void;
      const pending = new Promise<string>((resolve) => { release = () => resolve(""); });
      class PendingSession extends NativeSession { override screenshot() { return pending; } }
      const session = new PendingSession();
      try {
        const result = await runJourney({
          plan: { id: "pending-native-command", operations: [state, { ...state, id: "later", sequence: 1 }] },
          inputModes: [{ id: "default" }], signal: controller.signal, observerTimeoutMs: 20,
          executor: platform.executor(session, { executionObservers: [{
            name: "unfinished",
            async observeOperation(obs) {
              if (!("session" in obs)) return;
              const command = obs.session.screenshot();
              void command.catch(() => {});
              if (completion === "throw") throw new Error("processing failed");
              if (completion === "cancel") controller.abort(new Error("observer cancelled"));
              if (completion === "cancel" || completion === "timeout") await command;
            }
          }] })
        });
        assert.equal(result.ok, false);
        assert.equal(result.evidence.executions[0]!.operations.length, 1);
        assert.ok(result.errors.some((error) => error.name === "ObserverSessionIntegrityError"));
        if (completion === "throw") assert.match(JSON.stringify(result), /processing failed/);
        if (completion === "cancel") assert.match(JSON.stringify(result), /observer cancelled/);
        assert.ok(session.calls.includes("close"));
      } finally { release(); }
    });
  }
});
