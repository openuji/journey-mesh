import assert from "node:assert/strict";
import test from "node:test";
import { runJourney, withResourceScope, type JourneyPlan, type ResourceScopeSettlement } from "@openuji/journey-runner";
import { playwrightExecutor, toPlaywrightLocator } from "../src/index.js";

/** The body must complete: a scope whose body failed fails the test with the original error. */
async function completed<T>(settlement: Promise<ResourceScopeSettlement<T>>): Promise<ResourceScopeSettlement<T>> {
  const result = await settlement;
  if (result.kind === "failed") throw result.error;
  return result;
}

const operation = {
  id: "state-operation", sequence: 0, kind: "state",
  actorId: "actor", touchpointId: "touchpoint",
  entry: { id: "entry", stateId: "state" }, entryBinding: { id: "entry-binding", value: "entry" },
  state: { id: "state" }, surface: { id: "surface" },
  target: {
    expectedMatchCount: 1,
    bindings: [{ id: "binding", surfaceId: "surface", eventId: "presence", requiredInputModalityProfiles: [], locators: [{ id: "main", role: "main", features: [], contexts: [] }] }],
    observation: { stateId: "state", surfaceId: "surface", expectedMatchCount: 1, bindings: [] }
  }
} as const;
const plan = { id: "plan", operations: [operation] } as unknown as JourneyPlan;
const client = Object.freeze({
  name: "client",
  resolveEntry: () => Object.freeze({ kind: "url" as const, url: "https://example.test/" }),
  resolveTransitionValue: () => undefined
});

test("Playwright interprets only its explicit CustomLocator namespace and rejects others in preflight", async () => {
  const { extensions, ...custom } = { id: "custom", extensions: { "urn:openuji:playwright:css": { selector: "[data-example]" } }, features: [], contexts: [] };
  const calls: string[] = [];
  const root = { locator(selector: string) { calls.push(selector); return "resolved"; } };
  assert.equal(await toPlaywrightLocator(root as never, { ...custom, extensions }), "resolved");
  assert.deepEqual(calls, ["[data-example]"]);
  const invalid = { ...operation, target: { ...operation.target, bindings: [{ ...operation.target.bindings[0], locators: [{ ...custom, extensions: { "foreign:locator": "query" } }] }] } };
  assert.throws(() => playwrightExecutor({ client }).describeOperation!(invalid), /Unsupported CustomLocator/);
});

test("a browser that arrives after its cleanup window is still closed, and disposition stays unknown", async () => {
  const controller = new AbortController();
  let deliver!: (browser: never) => void;
  let closed = 0;
  const pending = new Promise<never>((done) => { deliver = done; });
  const result = await runJourney({
    plan,
    inputModes: [{ id: "cancelled" }],
    signal: controller.signal,
    cleanupTimeoutMs: 20,
    executor: playwrightExecutor({
      client,
      browserType: {
        launch() {
          controller.abort(new Error("Cancel browser startup"));
          return pending;
        }
      }
    })
  });
  assert.equal(result.ok, false);
  assert.equal(result.resourceDisposition.kind, "unknown");
  assert.match(JSON.stringify(result.resourceDisposition), /Playwright browser exceeded its 20ms timeout/);
  deliver({ async close() { closed++; } } as never);
  await new Promise<void>((done) => setImmediate(done));
  assert.equal(closed, 1);
});

test("a browser that arrives after cancellation but within its window is closed, and its close failure is reported", async () => {
  const controller = new AbortController();
  const result = await runJourney({
    plan,
    inputModes: [{ id: "cancelled" }],
    signal: controller.signal,
    executor: playwrightExecutor({
      client,
      browserType: {
        launch() {
          controller.abort(new Error("Cancel browser startup"));
          return new Promise<never>((done) => setTimeout(() => done({ async close() { throw new Error("browser close failed"); } } as never), 10));
        }
      }
    })
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors.map((error) => error.message), ["Cancel browser startup; cleanup failed: browser close failed"]);
  assert.equal(result.resourceDisposition.kind, "unknown");
});

test("a browser launch failure is reported once and not relabeled as cleanup failure", async () => {
  const result = await runJourney({
    plan,
    inputModes: [{ id: "launch-failure" }],
    executor: playwrightExecutor({
      client,
      browserType: { async launch() { throw new Error("launch failed"); } }
    })
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors.map((error) => error.message), ["launch failed"]);
});

test("concurrent requests for one actor share one context, closed once with the scope", async () => {
  const contexts: Array<{ closeCalls: number }> = [];
  const browser = {
    async newContext() {
      const contextRecord = { closeCalls: 0 };
      contexts.push(contextRecord);
      const page = { async goto() {}, async close() {} };
      return {
        async newPage() { return page; },
        async close() { contextRecord.closeCalls++; }
      };
    }
  };
  const settlement = await completed(withResourceScope({}, async (resources) => {
    const execution = playwrightExecutor({ client, browser: browser as never }).createSession({
      resources,
      context: { runId: "run", executionId: "shared-session", inputMode: { id: "inputMode" }, plan }
    });
    await execution.start();
    await Promise.all([execution.openEntry(operation), execution.openEntry(operation)]);
    assert.deepEqual(contexts.map((context) => context.closeCalls), [0]);
  }));
  assert.deepEqual(settlement.disposition, { kind: "released" });
  assert.deepEqual(contexts.map((context) => context.closeCalls), [1]);
});

test("HAR evidence has a distinct path for each actor, input mode, and run", async () => {
  const paths: string[] = [];
  const recordHar = { path: "/tmp/diagnostics/sharing.har", content: "embed" as const, urlFilter: "**/shares**" };
  const browser = {
    async newContext(options: import("playwright").BrowserContextOptions) {
      paths.push(options.recordHar!.path);
      assert.equal(options.recordHar!.content, "embed");
      assert.equal(options.recordHar!.urlFilter, "**/shares**");
      return { async newPage() { return { async goto() {}, async close() {} }; }, async close() {} };
    }
  };
  const executor = playwrightExecutor({ client, browser: browser as never, contextOptions: { recordHar } });
  for (const [runId, executionId] of [["run-1", "input-mode-1"], ["run-1", "input-mode-2"], ["run-2", "input-mode-1"]]) {
    await completed(withResourceScope({}, async (resources) => {
      const execution = executor.createSession({ resources, context: { runId, executionId, inputMode: { id: executionId }, plan } });
      await execution.start();
      await execution.openEntry(operation);
      await execution.openEntry(operation);
      await execution.openEntry({ ...operation, actorId: "another-actor" });
    }));
  }
  assert.equal(paths.length, 6, "An existing session reuses its context");
  assert.equal(new Set(paths).size, paths.length, "No context may overwrite another context's HAR");
  assert.ok(paths.every((path) => path.startsWith("/tmp/diagnostics/sharing.") && path.endsWith(".har")));
  assert.equal(recordHar.path, "/tmp/diagnostics/sharing.har");
});

test("unsupported Playwright bindings fail before browser allocation", async () => {
  let launches = 0;
  const invalid = structuredClone(plan);
  const state = invalid.operations[0];
  if (state?.kind !== "state") throw new Error("Expected state fixture");
  state.target.bindings[0]!.locators[0]!.role = "unsupported-provider-role";
  const result = await runJourney({
    plan: invalid,
    inputModes: [{ id: "preflight" }],
    executor: playwrightExecutor({
      client,
      browserType: { launch() { launches++; throw new Error("must not launch"); } }
    })
  });
  assert.equal(result.ok, false);
  assert.equal(launches, 0);
  assert.match(result.errors[0]!.message, /Unsupported Playwright role/);
});

test("Playwright exact-name features disambiguate partial accessible names", async () => {
  let options: Record<string, unknown> | undefined;
  const roleLocator = Object.freeze({ id: "role-locator" });
  const root = { getByRole(_role: string, value: Record<string, unknown>) { options = value; return roleLocator; } };
  const resolved = await toPlaywrightLocator(root as never, {
    id: "submit", role: "button", accessibleName: "Log in", contexts: [],
    features: [{ id: "exact-name", name: "accessible-name-exact", value: "true" }]
  });
  assert.strictEqual(resolved, roleLocator);
  assert.equal(options?.name, "Log in");
  assert.equal(options?.exact, true);
});

test("keyboard and pointer transitions without a selected materialization are rejected before any input", async () => {
  const transition: import("@openuji/journey-runner").TransitionPlanOperation = {
    ...operation, id: "activate", kind: "transition", transition: { id: "source-action", from: "state", to: "state" },
    from: { id: "state", type: "State" }, to: { id: "state", type: "State" }, effects: [],
    activation: { transitionId: "source-action", eventId: "activate", from: { id: "state", type: "State" }, to: { id: "state", type: "State" }, surfaceId: "surface", requiredInputModalityProfiles: [], bindings: [...operation.target.bindings] }
  };
  const page = { getByRole() { throw new Error("must not resolve a target"); }, async goto() {} };
  const browser = { async newContext() { return { async newPage() { return page; }, async close() {} }; } };
  for (const id of ["observability:pointer", "observability:keyboard"]) {
    const modality = { id };
    const input = { id: "input", modalities: [modality] };
    const actions: import("@openuji/journey-core").JourneyInputAction[] = [];
    const result = await runJourney({
      plan: { id: "commands", operations: [{ ...transition, activation: { ...transition.activation, requiredInputModalityProfiles: [input] } }] },
      inputModes: [{ id: "unmaterialized", selectInputModality() { return { inputModeId: "unmaterialized", inputModalityProfile: input, modality }; } }],
      executor: playwrightExecutor({ client, browser: browser as never, executionObservers: [{ name: "commands", onAction(action) { actions.push(action); } }] })
    });
    assert.equal(result.ok, false);
    assert.match(result.errors[0]!.message, new RegExp(`performs ${id} only through a declared TransitionMaterialization`));
    assert.deepEqual(actions, []);
  }
});

test("crashing or hanging Playwright observers never abort execution or suppress later observers", async () => {
  const observed: string[] = [];
  const locator = { async count() { return 1; }, first() { return { async waitFor() {} }; } };
  const page = { getByRole() { return locator; }, async goto() {}, async close() {} };
  const browser = { async newContext() { return { async newPage() { return page; }, async close() {} }; } };
  const second = { ...operation, id: "state-2", sequence: 1 };
  const result = await runJourney({
    plan: { id: "observer-isolation", operations: [operation, second] },
    inputModes: [{ id: "isolated" }],
    observerTimeoutMs: 30,
    executor: playwrightExecutor({
      client,
      browser: browser as never,
      executionObservers: [
        {
          name: "broken-observer",
          onExecutionStarted() { throw new Error("start hook crash"); },
          observeOperation(obs) {
            if (obs.operation.id === operation.id) throw new Error("screenshot failed");
            return new Promise(() => {});
          }
        },
        {
          name: "healthy-observer",
          onExecutionStarted() { observed.push("started"); },
          observeOperation(obs) { observed.push(obs.operation.id); }
        }
      ]
    })
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(observed, ["started", operation.id, second.id]);
  assert.equal(result.observerErrors?.length, 3);
  assert.match(result.observerErrors![0]!.message, /broken-observer \(onExecutionStarted\): start hook crash/);
  assert.match(result.observerErrors![1]!.message, /broken-observer \(observeOperation:state-asserted\): screenshot failed/);
  assert.match(result.observerErrors![2]!.message, /broken-observer \(observeOperation:state-asserted\) exceeded its 30ms timeout/);
});

test("deferred Playwright observer resume after timeout is revoked and circuit-broken; in-flight command taints session", async () => {
  const locator = { async count() { return 1; }, first() { return { async waitFor() {} }; } };
  let livePageReads = 0;
  let releaseIdle!: () => void;
  const idleGate = new Promise<void>((resolve) => { releaseIdle = resolve; });
  let lateError: unknown;
  let observerInvocations = 0;
  const second = { ...operation, id: "state-2", sequence: 1 };

  const cleanPage = {
    getByRole() { return locator; },
    async goto() {},
    async close() {},
    async evaluate() { livePageReads++; return "ok"; }
  };
  const cleanBrowser = { async newContext() { return { async newPage() { return cleanPage; }, async close() {} }; } };

  const cleanResult = await runJourney({
    plan: { id: "deferred-revocation", operations: [operation, second] },
    inputModes: [{ id: "clean" }],
    observerTimeoutMs: 30,
    executor: playwrightExecutor({
      client,
      browser: cleanBrowser as never,
      executionObservers: [{
        name: "deferred-idle",
        async observeOperation(obs) {
          observerInvocations++;
          if (obs.stage !== "state-asserted") return;
          await idleGate;
          try { await obs.page.evaluate(() => true); }
          catch (error) { lateError = error; }
        }
      }]
    })
  });
  releaseIdle();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(cleanResult.ok, true, JSON.stringify(cleanResult.errors));
  assert.equal(observerInvocations, 1, "timed-out observer must be disabled for state-2");
  assert.equal(livePageReads, 0, "revoked observer must not reach the live page");
  assert.ok(lateError instanceof Error && lateError.name === "ObservationRevokedError");

  // Now test an active in-flight page command when timeout fires: session is tainted and state-2 must not run.
  let state2Runs = 0;
  let releaseInFlight!: () => void;
  const inFlightGate = new Promise<Buffer>((resolve) => { releaseInFlight = () => resolve(Buffer.from("png")); });
  const taintedPage = {
    getByRole() { return locator; },
    async goto() {},
    async close() {},
    screenshot() { return inFlightGate; }
  };
  const taintedBrowser = { async newContext() { return { async newPage() { return taintedPage; }, async close() {} }; } };
  const taintedResult = await runJourney({
    plan: { id: "tainted-session", operations: [operation, second] },
    inputModes: [{ id: "tainted" }],
    observerTimeoutMs: 30,
    executor: playwrightExecutor({
      client,
      browser: taintedBrowser as never,
      executionObservers: [
        {
          name: "stuck-screenshot",
          async observeOperation(obs) {
            if (obs.stage === "state-asserted") await obs.page.screenshot();
          }
        },
        {
          name: "watcher",
          observeOperation(obs) { if (obs.operation.id === second.id) state2Runs++; }
        }
      ]
    })
  });
  releaseInFlight();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(taintedResult.ok, false);
  assert.equal(state2Runs, 0, "state-2 must not run on a session tainted by an active in-flight observer command");
  assert.equal(taintedResult.errors[0]!.name, "ObserverSessionIntegrityError");
  assert.match(taintedResult.observerErrors![0]!.message, /stuck-screenshot.*exceeded its 30ms timeout/);
});

for (const completion of ["return", "throw", "cancel", "timeout"] as const) {
  test(`Playwright observer ${completion} with a pending command stops session use and retains diagnostics`, async () => {
    const controller = new AbortController();
    let release!: () => void;
    const screenshot = new Promise<Buffer>((resolve) => { release = () => resolve(Buffer.from("png")); });
    let closed = 0;
    const locator = { async count() { return 1; }, first() { return { async waitFor() {} }; } };
    const page = { getByRole() { return locator; }, async goto() {}, async close() {}, screenshot() { return screenshot; } };
    const browser = { async newContext() { return { async newPage() { return page; }, async close() { closed++; } }; } };
    try {
      const result = await runJourney({
        plan: { id: "pending-command", operations: [operation, { ...operation, id: "later", sequence: 1 }] },
        inputModes: [{ id: "default" }], signal: controller.signal, observerTimeoutMs: 20,
        executor: playwrightExecutor({ client, browser: browser as never, executionObservers: [{
          name: "unfinished",
          async observeOperation(obs) {
            if (obs.stage !== "state-asserted") return;
            const pending = obs.page.screenshot();
            void pending.catch(() => {});
            if (completion === "throw") throw new Error("processing failed");
            if (completion === "cancel") controller.abort(new Error("observer cancelled"));
            if (completion === "timeout" || completion === "cancel") await pending;
          }
        }] })
      });
      assert.equal(result.ok, false);
      assert.equal(result.evidence.executions[0].operations.length, 1);
      assert.ok(result.errors.some((error) => error.name === "ObserverSessionIntegrityError"));
      if (completion === "throw") assert.match(JSON.stringify(result), /processing failed/);
      if (completion === "cancel") assert.match(JSON.stringify(result), /observer cancelled/);
      assert.equal(closed, 1);
    } finally { release(); }
  });
}

test("Playwright observation exposes only read capabilities and revokes synchronous and asynchronous child locators", async () => {
  let reads = 0;
  const locator = {
    async count() { reads++; return 1; }, first() { return this; }, last() { return this; }, nth() { return this; },
    async waitFor() {}, async all() { return [this]; }, locator() { return this; }, getByRole() { return this; },
    page() { throw new Error("native locator page escaped"); }, click() { throw new Error("native click escaped"); }
  };
  const page = {
    getByRole() { return locator; }, locator() { return locator; }, async goto() {}, async close() {},
    context() { throw new Error("native context escaped"); },
    get keyboard() { throw new Error("native keyboard escaped"); }, get mouse() { throw new Error("native mouse escaped"); }
  };
  const retained: import("../src/observation.js").PlaywrightObservationLocator[] = [];
  const result = await runJourney({ plan, inputModes: [{ id: "default" }], executor: playwrightExecutor({
    client, browser: { async newContext() { return { async newPage() { return page; }, async close() {} }; } } as never,
    executionObservers: [{ name: "reader", async observeOperation(obs) {
      if (!("page" in obs)) return;
      for (const name of ["context", "keyboard", "mouse", "goto", "close", "evaluateHandle"]) assert.equal(name in obs.page, false);
      for (const name of ["page", "click", "fill", "elementHandle"]) assert.equal(name in obs.locator, false);
      retained.push(obs.page.locator("main"), obs.locator.first(), obs.locator.nth(0), ...await obs.locator.all());
      assert.ok(Object.isFrozen(obs.page) && Object.isFrozen(obs.locator));
    } }]
  }) });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const before = reads;
  for (const handle of retained) assert.throws(() => handle.count(), { name: "ObservationRevokedError" });
  assert.equal(reads, before, "retained handles must not touch the live automation session");
});

test("trusted Playwright audit owns temporary instrumentation through timeout and restoration", async () => {
  const { withTrustedPlaywrightAudit } = await import("../src/observation.js");
  let release!: () => void;
  let restored!: () => void;
  const gate = new Promise<void>((done) => { release = done; });
  const cleanup = new Promise<void>((done) => { restored = done; });
  let instrumented = false;
  const locator = { async count() { return 1; }, first() { return { async waitFor() {} }; } };
  const page = { getByRole() { return locator; }, async goto() {}, async close() {} };
  const result = await runJourney({ plan: { ...plan, operations: [operation, { ...operation, id: "later", sequence: 1 }] },
    observerTimeoutMs: 20, inputModes: [{ id: "default" }], executor: playwrightExecutor({ client,
      browser: { async newContext() { return { async newPage() { return page; }, async close() {} }; } } as never,
      executionObservers: [{ name: "trusted-audit", async observeOperation(obs) {
        if (!("page" in obs)) return;
        await withTrustedPlaywrightAudit(obs.page, obs.locator, async (nativePage) => {
          assert.equal(nativePage, page);
          instrumented = true;
          try { await gate; }
          finally { instrumented = false; restored(); }
        });
      } }]
    }) });
  assert.equal(result.evidence.executions[0].operations.length, 1);
  assert.equal(result.resourceDisposition.kind, "unknown");
  assert.equal(instrumented, true);
  release(); await cleanup;
  assert.equal(instrumented, false);
});

test("targetFocus capability is revoked after observation ends, taints on timeout, and retained target handles dispose on teardown", async () => {
  let retainedTargetFocus: ((operationId: string) => Promise<unknown>) | undefined;
  let disposedHandles = 0;
  let evaluateCalls = 0;
  let stallTargetEvaluate: (() => void) | undefined;
  let stallNext = false;
  const mockElement = {
    async evaluate(fn: (el: { isConnected: boolean }) => unknown) {
      evaluateCalls++;
      if (stallNext) {
        stallNext = false;
        await new Promise<void>((resolve) => { stallTargetEvaluate = resolve; });
      }
      return fn({ isConnected: true });
    },
    async dispose() { disposedHandles++; }
  };
  const outcomeHandle = {
    async evaluate() { return null; },
    async getProperty() { return mockElement; },
    async dispose() {}
  };
  const locator = {
    async count() { return 1; },
    first() { return { async waitFor() {} }; },
    and() { return this; },
    async elementHandles() { return [{ async dispose() {} }]; }
  };
  const page = {
    isClosed() { return false; },
    getByRole() { return locator; },
    locator() { return locator; },
    keyboard: { async press() {} },
    async goto() {},
    async close() {},
    async evaluate(fn: unknown) {
      if (typeof fn === "function" && fn.name === "activeDescendantId") return null;
      return true;
    },
    async evaluateHandle(fn: unknown) {
      if (typeof fn === "function" && fn.name === "focusedObject") {
        return { async evaluate() { return true; }, async dispose() {} };
      }
      return outcomeHandle;
    }
  };
  const browser = { async newContext() { return { async newPage() { return page; }, async close() {} }; } };
  const modality = { id: "observability:keyboard" };
  const input = { id: "input", modalities: [modality] };
  const transition: import("@openuji/journey-runner").TransitionPlanOperation = {
    ...operation, id: "tx-open", sequence: 0, kind: "transition",
    transition: { id: "urn:inv:open", from: "state", to: "state" },
    from: { id: "state", type: "State" }, to: { id: "state", type: "State" }, effects: [],
    activation: { transitionId: "urn:inv:open", eventId: "activate", from: { id: "state", type: "State" }, to: { id: "state", type: "State" }, surfaceId: "surface", requiredInputModalityProfiles: [input], bindings: [...operation.target.bindings] },
    materializations: [{ id: "mat-open", transitionId: "urn:inv:open", modality, steps: [{ id: "act", kind: "activation" }] }]
  };
  const afterState = { ...operation, id: "state-after", sequence: 1 };
  const checkedPlan: JourneyPlan = {
    id: "checked-plan",
    operations: [transition, afterState],
    checks: [{ id: "check-1", kind: "urn:check:focus", at: "state-after", target: "tx-open" }]
  };
  let observedStatus: unknown;
  const result = await runJourney({
    plan: checkedPlan,
    inputModes: [{ id: "kb", selectInputModality: () => ({ inputModeId: "kb", inputModalityProfile: input, modality, materialization: transition.materializations![0] }) }],
    executor: playwrightExecutor({
      client,
      browser: browser as never,
      executionObservers: [{
        name: "focus-reader",
        async observeOperation(obs) {
          if (obs.stage !== "state-asserted") return;
          retainedTargetFocus = obs.targetFocus;
          observedStatus = await obs.targetFocus!("tx-open");
        }
      }]
    })
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(observedStatus, { status: "focused" });
  assert.equal(disposedHandles, 1, "retained check target handle must be disposed on session teardown");
  const readsBefore = evaluateCalls;
  assert.throws(() => retainedTargetFocus!("tx-open"), { name: "ObservationRevokedError" });
  assert.equal(evaluateCalls, readsBefore, "expired targetFocus capability must not touch retained handles");

  // Operations without check targets must not allocate or dispose check-target handles.
  disposedHandles = 0;
  const uncheckedResult = await runJourney({
    plan: { id: "unchecked-plan", operations: [transition, afterState] },
    inputModes: [{ id: "kb", selectInputModality: () => ({ inputModeId: "kb", inputModalityProfile: input, modality, materialization: transition.materializations![0] }) }],
    executor: playwrightExecutor({ client, browser: browser as never })
  });
  assert.equal(uncheckedResult.ok, true, JSON.stringify(uncheckedResult.errors));
  assert.equal(disposedHandles, 0);

  // A hanging targetFocus call taints the session on observer timeout and still disposes retained handles.
  disposedHandles = 0;
  stallNext = true;
  let laterRan = false;
  const taintedResult = await runJourney({
    plan: { ...checkedPlan, operations: [transition, afterState, { ...afterState, id: "state-later", sequence: 2 }] },
    observerTimeoutMs: 20,
    inputModes: [{ id: "kb", selectInputModality: () => ({ inputModeId: "kb", inputModalityProfile: input, modality, materialization: transition.materializations![0] }) }],
    executor: playwrightExecutor({
      client,
      browser: browser as never,
      executionObservers: [
        {
          name: "stuck-target-focus",
          async observeOperation(obs) {
            if (obs.stage === "state-asserted" && obs.operation.id === "state-after") await obs.targetFocus!("tx-open");
          }
        },
        {
          name: "later-watcher",
          observeOperation(obs) { if (obs.operation.id === "state-later") laterRan = true; }
        }
      ]
    })
  });
  stallTargetEvaluate?.();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(taintedResult.ok, false);
  assert.equal(laterRan, false, "subsequent operations must not run after an in-flight targetFocus timeout");
  assert.ok(taintedResult.errors.some((error) => error.name === "ObserverSessionIntegrityError"));
  assert.equal(disposedHandles, 1, "retained check target handle must still dispose after timeout taint");
});

test("activation capture cleans up on read failure, preserves input-dispatch errors, and classifies non-context errors accurately (M2)", async () => {
  const modality = { id: "observability:keyboard" };
  const input = { id: "input", modalities: [modality] };
  const transition: import("@openuji/journey-runner").TransitionPlanOperation = {
    ...operation, id: "tx-open", sequence: 0, kind: "transition",
    transition: { id: "urn:inv:open", from: "state", to: "state" },
    from: { id: "state", type: "State" }, to: { id: "state", type: "State" }, effects: [],
    activation: { transitionId: "urn:inv:open", eventId: "activate", from: { id: "state", type: "State" }, to: { id: "state", type: "State" }, surfaceId: "surface", requiredInputModalityProfiles: [input], bindings: [...operation.target.bindings] },
    materializations: [{ id: "mat-open", transitionId: "urn:inv:open", modality, steps: [{ id: "act", kind: "activation" }] }]
  };
  const afterState = { ...operation, id: "state-after", sequence: 1 };
  const checkedPlan: JourneyPlan = {
    id: "checked-m2",
    operations: [transition, afterState],
    checks: [{ id: "check-1", kind: "urn:check:focus", at: "state-after", target: "tx-open" }]
  };

  async function runScenario(scenario: {
    pressError?: Error;
    readError?: Error;
    handleEvaluateError?: Error;
  }) {
    const cleanedSlots: string[] = [];
    let candidateDisposals = 0;
    const mockElement = {
      async evaluate(fn: (el: { isConnected: boolean }) => unknown) {
        if (scenario.handleEvaluateError) throw scenario.handleEvaluateError;
        return fn({ isConnected: true });
      },
      async dispose() {}
    };
    const outcomeHandle = {
      async evaluate() { return null; },
      async getProperty() { return mockElement; },
      async dispose() {}
    };
    const locator = {
      async count() { return 1; },
      first() { return { async waitFor() {} }; },
      and() { return this; },
      async elementHandles() { return [{ async dispose() { candidateDisposals++; } }]; }
    };
    const page = {
      isClosed() { return false; },
      getByRole() { return locator; },
      locator() { return locator; },
      keyboard: {
        async press() { if (scenario.pressError) throw scenario.pressError; }
      },
      async goto() {},
      async close() {},
      async evaluate(fn: unknown, arg?: unknown) {
        if (typeof fn === "function" && fn.name === "activeDescendantId") return null;
        if (typeof arg === "string" && arg.startsWith("__journeyMeshActivation_")) cleanedSlots.push(arg);
        return true;
      },
      async evaluateHandle(fn: unknown) {
        if (typeof fn === "function" && fn.name === "focusedObject") {
          return { async evaluate() { return true; }, async dispose() {} };
        }
        if (scenario.readError) throw scenario.readError;
        return outcomeHandle;
      }
    };
    const browser = { async newContext() { return { async newPage() { return page; }, async close() {} }; } };
    let status: unknown;
    const result = await runJourney({
      plan: checkedPlan,
      inputModes: [{ id: "kb", selectInputModality: () => ({ inputModeId: "kb", inputModalityProfile: input, modality, materialization: transition.materializations![0] }) }],
      executor: playwrightExecutor({
        client,
        browser: browser as never,
        executionObservers: [{
          name: "focus-reader",
          async observeOperation(obs) {
            if (obs.stage === "state-asserted") status = await obs.targetFocus!("tx-open");
          }
        }]
      })
    });
    return { result, status: status as { status: string; reason?: string } | undefined, cleanedSlots, candidateDisposals };
  }

  // 1. Non-context read failure runs cleanup in finally and reports actual error rather than context destruction.
  const nonContext = await runScenario({ readError: new Error("protocol serialization failed") });
  assert.equal(nonContext.result.ok, true, JSON.stringify(nonContext.result.errors));
  assert.equal(nonContext.cleanedSlots.length, 1, "capture slot cleanup must run when read fails before in-page cleanup");
  assert.equal(nonContext.candidateDisposals, 1);
  assert.equal(nonContext.status?.status, "unknown");
  assert.match(nonContext.status?.reason ?? "", /failed to read activation target: protocol serialization failed/);
  assert.doesNotMatch(nonContext.status?.reason ?? "", /execution context was destroyed/);

  // 2. Execution-context-destroyed read failure attempts cleanup and reports context destruction accurately.
  const destroyed = await runScenario({ readError: new Error("Execution context was destroyed, most likely because of a navigation") });
  assert.equal(destroyed.result.ok, true);
  assert.equal(destroyed.cleanedSlots.length, 1);
  assert.equal(destroyed.status?.status, "unknown");
  assert.match(destroyed.status?.reason ?? "", /execution context was destroyed during activation/);

  // 3. Input-dispatch failure propagates as an execution error while cleanup and candidate disposal still run.
  const dispatchFailed = await runScenario({ pressError: new Error("keyboard press failed") });
  assert.equal(dispatchFailed.result.ok, false);
  assert.match(dispatchFailed.result.errors[0]?.message ?? "", /keyboard press failed/);
  assert.equal(dispatchFailed.cleanedSlots.length, 1);
  assert.equal(dispatchFailed.candidateDisposals, 1);

  // 4. Non-context handle evaluation error during checkTargetFocus reports actual error rather than context destruction.
  const focusReadError = await runScenario({ handleEvaluateError: new Error("protocol error") });
  assert.equal(focusReadError.result.ok, true);
  assert.equal(focusReadError.status?.status, "unknown");
  assert.match(focusReadError.status?.reason ?? "", /failed to verify focus on the target element: protocol error/);
  assert.doesNotMatch(focusReadError.status?.reason ?? "", /execution context.*destroyed/);
});
