import assert from "node:assert/strict";
import test from "node:test";
import { access, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { serviceLifecycle } from "@openuji/journey-plugin";
import { executeSuite, prepareSuite, runSuite, validateSuite } from "../src/index.js";

const plugin = (name: string) => fileURLToPath(new URL(`./fixtures/${name}.mjs`, import.meta.url));
async function fixture(failService = false, failObserver = false) {
  const directory = await mkdtemp(join(tmpdir(), "runtime-observers-"));
  await writeFile(join(directory, "model.json"), JSON.stringify({ journeys: ["task"] }));
  const path = join(directory, "mesh.yaml");
  const config = { kind: "suite", model: { use: plugin("model") }, modalitySelectors: { default: { use: plugin("modality-selector") } },
    runtimeObservers: [{ use: plugin("runtime-observer"), options: { fail: failObserver } }],
    services: { fixture: { use: plugin("observable-service"), options: { fail: failService } } },
    executors: { web: { use: plugin("executor"), options: { name: "web", log: "events.jsonl" } } },
    tests: { task: { services: ["fixture"], journeys: [{ id: "task", source: "model.json", select: "task", executor: "web" }],
      inputModes: [{ id: "default", journeys: { task: "default" } }] } } };
  await writeFile(path, stringify(config));
  return { path, directory, config };
}

test("runtime observers preflight without construction and are fresh for each execution of a prepared suite", async () => {
  const f = await fixture();
  const prepared = await prepareSuite(f.path);
  await assert.rejects(access(join(f.directory, "runtime-events")));
  for (const name of ["first", "second"]) {
    const run = await executeSuite(prepared, { outputDir: join(f.directory, name) });
    assert.equal(run.ok, true, JSON.stringify(run.errors));
    assert.deepEqual(run.files.map((file) => file.href), ["diagnostics/observer-01/fixture.json"]);
  }
  assert.deepEqual((await readFile(join(f.directory, "runtime-events"), "utf8")).trim().split("\n"),
    Array(2).fill(["observer-created", "captured", "disposed", "observer-closed"]).flat());
});

test("partial service startup failure is observed before compensation and still closes the collector", async () => {
  const f = await fixture(true);
  const run = await runSuite(f.path);
  assert.equal(run.ok, false);
  assert.match(run.errors[0].message, /startup failed/);
  assert.equal(run.files.length, 1);
  assert.deepEqual((await readFile(join(f.directory, "runtime-events"), "utf8")).trim().split("\n"),
    ["observer-created", "captured", "disposed", "observer-closed"]);
});

test("runtime capture failure is retained separately and cannot change a passing journey verdict or prevent disposal", async () => {
  const f = await fixture(false, true);
  const run = await runSuite(f.path);
  assert.equal(run.ok, true, JSON.stringify(run.errors));
  assert.deepEqual(run.files.map((file) => file.href), ["diagnostics/errors.json"]);
  const errors = JSON.parse(await readFile(join(f.directory, "test-results", "diagnostics", "errors.json"), "utf8"));
  assert.equal(errors[0].message, "runtime capture failed");
  assert.match(await readFile(join(f.directory, "runtime-events"), "utf8"), /captured\ndisposed\nobserver-closed/);
});

test("the host publishes each service's lifecycle around startup and release, also when startup fails", async () => {
  for (const [failService, phases] of [[false, ["starting", "ready", "releasing", "released"]], [true, ["starting", "failed"]]] as const) {
    const f = await fixture(failService);
    await writeFile(f.path, stringify({ ...f.config, runtimeObservers: [{ use: plugin("lifecycle-observer") }] }));
    await runSuite(f.path);
    assert.deepEqual((await readFile(join(f.directory, "lifecycle"), "utf8")).trim().split("\n"), phases.map((phase) => `services.fixture ${phase}`));
  }
});

test("invalid runtime observer settings fail before resources or observer instances exist", async () => {
  const f = await fixture();
  await writeFile(f.path, stringify({ ...f.config, runtimeObservers: [{ use: plugin("runtime-observer"), options: { invalid: true } }] }));
  await assert.rejects(validateSuite(f.path), /invalid runtime observer/);
  await assert.rejects(access(join(f.directory, "runtime-events")));
});

test("the suite's runtimeObserverTimeoutMs releases a resource owner from an observer that asks to wait longer", async () => {
  const f = await fixture();
  await writeFile(f.path, stringify({ ...f.config, runtimeObserverTimeoutMs: 50, runtimeObservers: [{ use: plugin("runtime-observer"), options: { hang: true } }] }));
  const started = Date.now();
  const run = await runSuite(f.path);
  assert.ok(Date.now() - started < 30_000, "disposal waited for the observer's own hour-long timeout");
  assert.equal(run.ok, true, JSON.stringify(run.errors));
  assert.match(await readFile(join(f.directory, "runtime-events"), "utf8"), /captured\ndisposed\nobserver-closed/);
  const errors = JSON.parse(await readFile(join(f.directory, "test-results", "diagnostics", "errors.json"), "utf8"));
  assert.match(errors[0].message, /runtimeObserverTimeoutMs of 50ms/);
});

test("an invalid runtimeObserverTimeoutMs fails preflight", async () => {
  const f = await fixture();
  for (const value of [0, -5, 1.5, "soon"]) {
    await writeFile(f.path, stringify({ ...f.config, runtimeObserverTimeoutMs: value }));
    await assert.rejects(validateSuite(f.path), /runtimeObserverTimeoutMs must be a positive integer/);
  }
});

test("a partially started observer is detached immediately and does not affect other runtime observers", async () => {
  const f = await fixture();
  await writeFile(f.path, stringify({ ...f.config, runtimeObservers: [
    { use: plugin("runtime-observer"), options: { failStart: true } }, ...f.config.runtimeObservers
  ] }));
  const run = await runSuite(f.path);
  assert.equal(run.ok, true, JSON.stringify(run.errors));
  assert.deepEqual((await readFile(join(f.directory, "runtime-events"), "utf8")).trim().split("\n"),
    ["observer-created", "observer-closed", "observer-created", "captured", "disposed", "observer-closed"]);
  assert.deepEqual(run.files.map((file) => file.href), ["diagnostics/observer-02/fixture.json", "diagnostics/errors.json"]);
});

test("hanging runtime observer start and close are bounded by runtimeObserverTimeoutMs and never fail the suite", async () => {
  const f = await fixture();
  await writeFile(f.path, stringify({
    ...f.config,
    runtimeObserverTimeoutMs: 40,
    runtimeObservers: [
      { use: plugin("runtime-observer"), options: { hangStart: true } },
      { use: plugin("runtime-observer"), options: { hangClose: true } },
      ...f.config.runtimeObservers
    ]
  }));
  const started = Date.now();
  const run = await runSuite(f.path);
  assert.ok(Date.now() - started < 5_000, "suite hung waiting for runtime observer lifecycle");
  assert.equal(run.ok, true, JSON.stringify(run.errors));
  assert.ok(run.files.some((file) => file.href === "diagnostics/observer-03/fixture.json"));
  const errors = JSON.parse(await readFile(join(f.directory, "test-results", "diagnostics", "errors.json"), "utf8"));
  assert.ok(errors.some((item: { message: string }) => /runtimeObservers\[0\] start exceeded its 40ms timeout/.test(item.message)));
  assert.ok(errors.some((item: { message: string }) => /runtimeObservers\[1\] close exceeded its 40ms timeout/.test(item.message)));
});

test("late-created runtime observers are compensated and failed-start subscriptions are revoked without relying on close()", async () => {
  const f = await fixture();
  const stateKey = "__journeyRuntimeObserverLateTest";
  let releaseCreate!: () => void;
  let releaseStart!: () => void;
  const state = {
    createGate: new Promise<void>((resolve) => { releaseCreate = resolve; }),
    startGate: new Promise<void>((resolve) => { releaseStart = resolve; }),
    lateCreateClosed: 0,
    lateStartClosed: 0,
    revokedDeliveries: 0,
    lateSubscribeRejected: false
  };
  (globalThis as Record<string, unknown>)[stateKey] = state;

  const lateCreatePlugin = join(f.directory, "late-create-observer.mjs");
  await writeFile(lateCreatePlugin, `
export const journeyMeshPlugin = {
  kind: "runtime-observer",
  parse() { return {}; },
  async create() {
    await globalThis.${stateKey}.createGate;
    return {
      start() {},
      close() { globalThis.${stateKey}.lateCreateClosed++; }
    };
  }
};
`);

  const lateStartPlugin = join(f.directory, "late-start-observer.mjs");
  const topicUrl = new URL("./fixtures/runtime-topic.mjs", import.meta.url).href;
  await writeFile(lateStartPlugin, `
import { topic } from ${JSON.stringify(topicUrl)};
export const journeyMeshPlugin = {
  kind: "runtime-observer",
  parse() { return {}; },
  create() {
    return {
      async start(source) {
        source.subscribe(topic, () => { globalThis.${stateKey}.revokedDeliveries++; }, { name: "zombie" });
        await globalThis.${stateKey}.startGate;
        try {
          source.subscribe(topic, () => {}, { name: "after-revoke" });
        } catch {
          globalThis.${stateKey}.lateSubscribeRejected = true;
        }
      },
      close() {
        globalThis.${stateKey}.lateStartClosed++;
        throw new Error("uncooperative close");
      }
    };
  }
};
`);

  try {
    await writeFile(f.path, stringify({
      ...f.config,
      runtimeObserverTimeoutMs: 35,
      runtimeObservers: [
        { use: lateCreatePlugin },
        { use: lateStartPlugin },
        ...f.config.runtimeObservers
      ]
    }));
    const run = await runSuite(f.path);
    assert.equal(run.ok, true, JSON.stringify(run.errors));
    assert.equal(state.revokedDeliveries, 0, "failed-start observer subscription must be revoked before service events publish");
    assert.equal(state.lateStartClosed, 1, "initial close attempt must run after start timeout");
    const errors = JSON.parse(await readFile(join(f.directory, "test-results", "diagnostics", "errors.json"), "utf8")) as { message: string }[];
    const messages = errors.map((item) => item.message);
    assert.ok(messages.includes("runtimeObservers[0] disposal unconfirmed: late create compensation has not settled"), messages.join("\n"));
    assert.ok(messages.includes("runtimeObservers[1] disposal unconfirmed: late start compensation has not settled"), messages.join("\n"));

    releaseCreate();
    releaseStart();
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(state.lateCreateClosed, 1, "late-created runtime observer must be compensated via close()");
    assert.equal(state.lateSubscribeRejected, true, "revoked source must reject late subscribe() calls");
    assert.equal(state.lateStartClosed, 2, "late-finishing start() must trigger compensation close()");
  } finally {
    delete (globalThis as Record<string, unknown>)[stateKey];
  }
});

test("a late start's compensating close waits for the pending close, and unsettled compensation is recorded", async () => {
  const f = await fixture();
  const stateKey = "__journeyRuntimeObserverSerialCloseTest";
  let releaseStart!: () => void;
  let releaseClose!: () => void;
  const state = {
    startGate: new Promise<void>((resolve) => { releaseStart = resolve; }),
    closeGate: new Promise<void>((resolve) => { releaseClose = resolve; }),
    closes: 0,
    active: 0,
    maxActive: 0
  };
  (globalThis as Record<string, unknown>)[stateKey] = state;
  const plugin = join(f.directory, "slow-close-observer.mjs");
  await writeFile(plugin, `
const state = globalThis.${stateKey};
export const journeyMeshPlugin = {
  kind: "runtime-observer",
  parse() { return {}; },
  create() {
    return {
      async start() { await state.startGate; },
      async close() {
        state.closes++;
        state.maxActive = Math.max(state.maxActive, ++state.active);
        try { if (state.closes === 1) await state.closeGate; } finally { state.active--; }
      }
    };
  }
};
`);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
  try {
    await writeFile(f.path, stringify({ ...f.config, runtimeObserverTimeoutMs: 35, runtimeObservers: [{ use: plugin }, ...f.config.runtimeObservers] }));
    const run = await runSuite(f.path);
    assert.equal(run.ok, true, JSON.stringify(run.errors));
    const errors = JSON.parse(await readFile(join(f.directory, "test-results", "diagnostics", "errors.json"), "utf8")) as { message: string }[];
    const messages = errors.map((item) => item.message);
    assert.ok(messages.some((message) => /runtimeObservers\[0\] start exceeded its 35ms timeout/.test(message)), messages.join("\n"));
    assert.ok(messages.some((message) => /runtimeObservers\[0\] close exceeded its 35ms timeout/.test(message)), messages.join("\n"));
    assert.ok(messages.includes("runtimeObservers[0] disposal unconfirmed: late start compensation has not settled"), messages.join("\n"));

    // The late start completes while the first close is still pending: its compensation must queue behind it.
    releaseStart();
    await settle();
    assert.equal(state.closes, 1, "compensation must not call close() while an earlier close() is still running");
    releaseClose();
    await settle();
    assert.equal(state.closes, 2, "a late start must be compensated once the earlier close() settles");
    assert.equal(state.maxActive, 1);
  } finally {
    releaseStart();
    releaseClose();
    delete (globalThis as Record<string, unknown>)[stateKey];
  }
});

for (const phase of ["environment", "executor", "modality-selector"] as const) {
  test(`${phase} diagnostic publication cannot spend the functional execution budget`, async () => {
    const f = await fixture();
    const producer = join(f.directory, "functional-producer.mjs");
    const observer = join(f.directory, "diagnostic-consumer.mjs");
    const publish = `await context.observations.publish(topic, { value: 1 }); await context.observations.publish(topic, { value: 2 });`;
    const implementation = phase === "environment"
      ? `{ setup: async () => { ${publish} } }`
      : phase === "modality-selector"
        ? `{ id: "diagnostic-input-mode", async appliesTo(_operation, execution) { if (execution.runId !== "preflight") { ${publish} } return true; } }`
        : `{ name: "diagnostic-executor", createSession() { return { async start() { ${publish} }, openEntry() {}, assertState() {}, performTransition() {}, recordControlFlow() {}, close() {} }; } }`;
    await writeFile(producer, `const topic = Object.freeze({ id: "test/functional-diagnostics", parse: (v) => v });
      export const journeyMeshPlugin = { kind: "${phase}",
        ${phase === "executor" ? 'observationContract: { id: "fixture", parse: (v) => v },' : ""}
        parse: options => options,
        create(_options, context) { return ${implementation}; } };`);
    await writeFile(observer, `const topic = Object.freeze({ id: "test/functional-diagnostics", parse: (v) => v });
      export const journeyMeshPlugin = { kind: "runtime-observer", parse: options => options,
        create(_options, context) { let calls = 0; let aborted = false; let healthy = 0;
          return { start(source) {
            source.subscribe(topic, (_event, signal) => { calls++; signal.addEventListener("abort", () => { aborted = true; }); return new Promise(() => {}); }, { name: "hanging-diagnostic" });
            source.subscribe(topic, () => { healthy++; }, { name: "healthy-diagnostic" });
          }, async close() { await context.artifacts.write({ name: "delivery.json", data: JSON.stringify({ calls, aborted, healthy }), contentType: "application/json" }); } };
        } };`);
    const config = structuredClone(f.config);
    Object.assign(config, { runtimeObserverTimeoutMs: 250, runtimeObservers: [{ use: observer }] });
    Object.assign(config.tests.task, { timeoutMs: 100 });
    if (phase === "environment") Object.assign(config.tests.task, { environment: { use: producer } });
    if (phase === "executor") Object.assign(config.executors.web, { use: producer });
    if (phase === "modality-selector") Object.assign(config.modalitySelectors.default, { use: producer });
    await writeFile(f.path, stringify(config));
    const run = await runSuite(f.path);
    assert.equal(run.ok, true, JSON.stringify(run));
    assert.equal(run.tests[0].result.ok, true);
    const delivery = JSON.parse(await readFile(join(f.directory, "test-results/diagnostics/observer-01/delivery.json"), "utf8"));
    assert.deepEqual(delivery, { calls: 1, aborted: true, healthy: 2 });
    const errors = JSON.parse(await readFile(join(f.directory, "test-results/diagnostics/errors.json"), "utf8"));
    assert.equal(errors.filter((error: { observer: string }) => error.observer === "hanging-diagnostic").length, 1);
  });
}

for (const compensationFails of [false, true]) {
  test(`abandoned acquisition quarantines the next test before late compensation ${compensationFails ? "fails" : "succeeds"}`, async () => {
    const f = await fixture();
    let release!: () => void;
    const state = { gate: new Promise<void>((done) => { release = done; }), laterStarts: 0, compensations: 0 };
    const stateKey = "__journeyAbandonedAcquisition";
    (globalThis as Record<string, unknown>)[stateKey] = state;
    const producer = join(f.directory, "pending-executor.mjs");
    await writeFile(producer, `export const journeyMeshPlugin = {
      kind: "executor", observationContract: { id: "fixture", parse: (v) => v }, parse: options => options,
      create(_options, context) { return { name: "pending-resource", createSession({ context: execution }) {
        return { async start() {
          const state = globalThis.${stateKey};
          if (context.testId === "task") { await state.gate; state.compensations++; if (${compensationFails}) throw new Error("late compensation failed"); }
          else state.laterStarts++;
        }, openEntry() {}, assertState() {}, performTransition() {}, recordControlFlow() {}, close() {} };
      } }; }
    };`);
    const config = structuredClone(f.config);
    Object.assign(config.executors.web, { use: producer });
    Object.assign(config.tests.task, { timeoutMs: 40 });
    Object.assign(config.tests, { later: structuredClone(config.tests.task) });
    await writeFile(f.path, stringify(config));
    try {
      const run = await runSuite(f.path);
      assert.deepEqual(run.tests.map((test) => test.id), ["task"]);
      assert.equal(run.tests[0].result.resourceDisposition.kind, "unknown");
      assert.equal(state.laterStarts, 0);
      assert.equal(state.compensations, 0);
      assert.match(JSON.stringify(run.tests[0].result.resourceDisposition), /AbandonedExecutionWorkError/);
      release(); await new Promise<void>((done) => setImmediate(done));
      assert.equal(state.compensations, 1);
      assert.equal(state.laterStarts, 0);
    } finally { release(); delete (globalThis as Record<string, unknown>)[stateKey]; }
  });
}

test("hanging release diagnostics pause the cleanup window and never fail service cleanup", async () => {
  const f = await fixture();
  const observer = join(f.directory, "hanging-release-observer.mjs");
  await writeFile(observer, `const topic = Object.freeze({ id: ${JSON.stringify(serviceLifecycle.id)}, parse: (v) => v });
export const journeyMeshPlugin = {
  kind: "runtime-observer",
  parse: (options) => options,
  create() {
    return {
      start(source) {
        source.subscribe(topic, (event) => {
          if (event.value.phase === "releasing") return new Promise(() => {});
        }, { name: "hanging-release" });
      },
      close() {}
    };
  }
};`);
  await writeFile(f.path, stringify({
    ...f.config,
    cleanupTimeoutMs: 50,
    runtimeObserverTimeoutMs: 300,
    runtimeObservers: [{ use: observer }]
  }));
  const run = await runSuite(f.path);
  assert.equal(run.ok, true, JSON.stringify(run.errors));
  assert.deepEqual(run.errors, []);
  const errors = JSON.parse(await readFile(join(f.directory, "test-results/diagnostics/errors.json"), "utf8")) as { observer: string; message: string }[];
  assert.ok(errors.some((entry) => entry.observer === "hanging-release" && /300ms/.test(entry.message)), JSON.stringify(errors));
});

test("a runtime observer whose start hangs past its deadline and then rejects is closed again, while an in-time rejection is closed once", async () => {
  const f = await fixture();
  const stateKey = "__journeyRuntimeObserverLateRejectTest";
  let rejectStart!: (error: Error) => void;
  const state = {
    startGate: new Promise<void>((_resolve, reject) => { rejectStart = reject; }),
    lateRejectCloses: 0,
    inTimeRejectCloses: 0
  };
  (globalThis as Record<string, unknown>)[stateKey] = state;

  const lateRejectPlugin = join(f.directory, "late-reject-observer.mjs");
  await writeFile(lateRejectPlugin, `
export const journeyMeshPlugin = {
  kind: "runtime-observer",
  parse() { return {}; },
  create() {
    return {
      async start() { await globalThis.${stateKey}.startGate; },
      close() { globalThis.${stateKey}.lateRejectCloses++; }
    };
  }
};`);

  const inTimeRejectPlugin = join(f.directory, "intime-reject-observer.mjs");
  await writeFile(inTimeRejectPlugin, `
export const journeyMeshPlugin = {
  kind: "runtime-observer",
  parse() { return {}; },
  create() {
    return {
      async start() { throw new Error("failed immediately"); },
      close() { globalThis.${stateKey}.inTimeRejectCloses++; }
    };
  }
};`);

  try {
    await writeFile(f.path, stringify({
      ...f.config,
      runtimeObserverTimeoutMs: 30,
      runtimeObservers: [
        { use: lateRejectPlugin },
        { use: inTimeRejectPlugin },
        ...f.config.runtimeObservers
      ]
    }));
    const run = await runSuite(f.path);
    assert.equal(run.ok, true, JSON.stringify(run.errors));
    assert.equal(state.lateRejectCloses, 1);
    assert.equal(state.inTimeRejectCloses, 1);

    rejectStart(new Error("late start failure"));
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    assert.equal(state.lateRejectCloses, 2);
    assert.equal(state.inTimeRejectCloses, 1);
  } finally {
    rejectStart(new Error("cleanup"));
    delete (globalThis as Record<string, unknown>)[stateKey];
  }
});
