import assert from "node:assert/strict";
import test from "node:test";
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import type { JourneyObserverComponent } from "@openuji/journey-plugin";
import type { JourneyObserverOutput, JourneyMeasurement } from "@openuji/journey-core";
import type { RunResult } from "@openuji/journey-runner";
import { readRunRecord } from "@openuji/journey-run-record/node";
import { collectObserverOutputs, runSuite } from "../src/index.js";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}.mjs`, import.meta.url));
const result = { resourceDisposition: { kind: "released" }, ok: true, runId: "run", plan: { id: "plan" }, errors: [], assessments: [], executions: [{ executionId: "execution", profileId: "default", outcome: { kind: "passed" } }], evidence: { executions: [] } } as unknown as RunResult;
const metric = (overrides: Partial<JourneyMeasurement> = {}): JourneyMeasurement => ({ id: "effort", label: "Effort", method: "count", unit: "command", aggregation: "count", status: "available", value: 1, scope: { runId: "run", executionId: "execution", profileId: "default", operationIds: [] }, ...overrides });
const observer = (output: () => unknown): JourneyObserverComponent => ({ observer: {}, output: async () => output() as JourneyObserverOutput });
const valid = (id: string, measurements = [metric()]) => ({ id, kind: "custom", measurements, evidence: {}, errors: [] });

test("observer outputs are checked against the run and failures never hide other outputs", async () => {
  const { outputs, errors } = await collectObserverOutputs([
    observer(() => valid("first")),
    observer(() => { throw new Error("observer crashed"); }),
    observer(() => ({ id: "broken" })),
    observer(() => valid("first")),
    observer(() => valid("foreign", [metric({ scope: { runId: "another-run", executionId: "execution", profileId: "default", operationIds: [] } })])),
    observer(() => valid("twice", [metric(), metric()])),
    observer(() => valid("infinite", [metric({ value: Number.POSITIVE_INFINITY })])),
    observer(() => valid("last"))
  ], result);
  assert.deepEqual(outputs.map((output) => output.id), ["first", "last"]);
  assert.deepEqual(errors.map((error) => error.message), [
    "observer crashed", "Invalid observer output", "Duplicate observer output first", "Measurement effort does not match the execution", "Duplicate measurement effort", "Measurements must be finite"
  ]);
  assert.ok(Object.isFrozen(outputs[0]));
});

test("service provenance and evidence reach the run record with relative hrefs", async () => {
  const directory = await mkdtemp(join(tmpdir(), "journey-services-"));
  await writeFile(join(directory, "model.json"), JSON.stringify({ journeys: ["task"] }));
  await writeFile(join(directory, "mesh.yaml"), stringify({
    kind: "suite", label: "Fixture system", outputDir: "results", model: { use: fixture("model") },
    services: { stack: { use: fixture("service"), options: { name: "stack", log: "events.jsonl", identity: { version: "1.2.3" } } } },
    executors: { executor: { use: fixture("executor"), options: { name: "executor", log: "events.jsonl" } } },
    profiles: { default: { use: fixture("profile") } },
    tests: { task: { services: ["stack"], journeys: [{ id: "task", source: "model.json", select: "task", executor: "executor" }], profiles: [{ id: "default", journeys: { task: "default" } }] } }
  }));
  const run = await runSuite(join(directory, "mesh.yaml"));
  assert.equal(run.ok, true);
  assert.equal(run.label, "Fixture system");
  assert.deepEqual(run.provenance, { stack: { version: "1.2.3" } });
  assert.deepEqual(run.files.map((file) => file.href), ["services/stack/stack.identity.json"]);
  // The model document snapshot is recorded with the run and referenced by each journey segment.
  assert.deepEqual(run.tests[0].segments, [{ id: "task", journeyId: "task", executor: "executor", view: "model.json" }]);
  assert.deepEqual(run.tests[0].views, { "model.json": { format: "fixture", document: { journeys: ["task"] } } });
  const saved = await readRunRecord(join(directory, "results"));
  assert.deepEqual(saved.provenance, run.provenance);
  assert.ok(saved.startedAt <= saved.finishedAt);
  // Run records are portable: no local absolute path survives anywhere in them.
  const absolute: string[] = [];
  const walk = (value: unknown, path: string): void => {
    if (typeof value === "string" && (value.startsWith("/") || value.includes(directory))) absolute.push(path);
    else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) walk(item, `${path}.${key}`);
  };
  walk(saved, "run");
  assert.deepEqual(absolute, []);
});

test("recorded observer outputs keep only contract fields, so no presentation data enters the run record", async () => {
  const { outputs } = await collectObserverOutputs([observer(() => ({ ...valid("extra"), nodes: [{ executionId: "execution", operationId: "op", metrics: { kind: "axe" } }], html: "<p>" }))], result);
  assert.deepEqual(Object.keys(outputs[0]).sort(), ["errors", "evidence", "id", "kind", "measurements"]);
});

test("evidence written by a service before failed startup remains in the failed run", async () => {
  const directory = await mkdtemp(join(tmpdir(), "journey-failed-service-"));
  const path = join(directory, "mesh.yaml");
  await writeFile(join(directory, "model.json"), JSON.stringify({ journeys: ["task"] }));
  await writeFile(path, stringify({
    kind: "suite", model: { use: fixture("model") },
    services: { stack: { use: fixture("service"), options: { name: "stack", log: "events.jsonl", failUp: true, identity: { version: "failed-start" } } } },
    executors: { executor: { use: fixture("executor"), options: { name: "executor", log: "events.jsonl" } } },
    profiles: { default: { use: fixture("profile") } },
    tests: { task: { services: ["stack"], journeys: [{ id: "task", source: "model.json", select: "task", executor: "executor" }], profiles: [{ id: "default", journeys: { task: "default" } }] } }
  }));
  const run = await runSuite(path);
  assert.equal(run.ok, false); assert.equal(run.tests.length, 0);
  assert.match(run.errors[0].message, /up failure/);
  assert.deepEqual(run.files.map((file) => file.href), ["services/stack/stack.identity.json"]);
});

test("live evidence writes stay out of an existing outputDir until publication and workdirs are cleaned up", async () => {
  const directory = await mkdtemp(join(tmpdir(), "journey-atomic-publish-"));
  const outputDir = join(directory, "results");
  await writeFile(join(directory, "model.json"), JSON.stringify({ journeys: ["task"] }));
  const configPath = join(directory, "mesh.yaml");
  const writeConfig = (version: string) => writeFile(configPath, stringify({
    kind: "suite", outputDir: "results", model: { use: fixture("model") },
    services: { stack: { use: fixture("service"), options: { name: "stack", log: "events.jsonl", identity: { version } } } },
    executors: { executor: { use: fixture("executor"), options: { name: "executor", log: "events.jsonl" } } },
    profiles: { default: { use: fixture("profile") } },
    tests: { task: { services: ["stack"], journeys: [{ id: "task", source: "model.json", select: "task", executor: "executor" }], profiles: [{ id: "default", journeys: { task: "default" } }] } }
  }));

  await writeConfig("v1");
  const first = await runSuite(configPath);
  assert.equal(first.ok, true);
  const v1Evidence = await readFile(join(outputDir, "services/stack/stack.identity.json"), "utf8");
  assert.equal(JSON.parse(v1Evidence).version, "v1");

  // During the second run, service startup has already written v2 evidence before the first operation runs.
  // Verify the live outputDir still contains v1 untouched during execution.
  await writeConfig("v2");
  let midRunVersion: string | undefined;
  const second = await runSuite(configPath, {
    progress: [{
      async publish(event) {
        if (event.type === "operation-started") {
          midRunVersion = JSON.parse(await readFile(join(outputDir, "services/stack/stack.identity.json"), "utf8")).version;
        }
      }
    }]
  });
  assert.equal(second.ok, true);
  assert.equal(midRunVersion, "v1");
  assert.equal(JSON.parse(await readFile(join(outputDir, "services/stack/stack.identity.json"), "utf8")).version, "v2");
  // No leftover sibling work/staging directories remain.
  const entries = await readdir(directory);
  assert.deepEqual(entries.filter((name) => name.startsWith(".journey-")), []);
});

test("executeSuite rejects a source workspace outputDir before starting any service", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "journey-bad-output-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const outputDir = join(directory, "workspace");
  await mkdir(outputDir, { recursive: true });
  await writeFile(join(outputDir, "package.json"), "{}");
  await writeFile(join(directory, "model.json"), JSON.stringify({ journeys: ["task"] }));
  await writeFile(join(directory, "mesh.yaml"), stringify({
    kind: "suite", outputDir: "workspace", model: { use: fixture("model") },
    services: { stack: { use: fixture("service"), options: { name: "stack", log: "events.jsonl", identity: { version: "1" } } } },
    executors: { executor: { use: fixture("executor"), options: { name: "executor", log: "events.jsonl" } } },
    profiles: { default: { use: fixture("profile") } },
    tests: { task: { services: ["stack"], journeys: [{ id: "task", source: "model.json", select: "task", executor: "executor" }], profiles: [{ id: "default", journeys: { task: "default" } }] } }
  }));
  await assert.rejects(runSuite(join(directory, "mesh.yaml")), /source workspace/);
  await assert.rejects(access(join(directory, "events.jsonl")));
});

test("executeSuite refuses outputDir '.' on a standalone project directory without git or npm markers", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "journey-standalone-project-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "model.json"), JSON.stringify({ journeys: ["task"] }));
  const configPath = join(directory, "mesh.yaml");
  await writeFile(configPath, stringify({
    kind: "suite", outputDir: ".", model: { use: fixture("model") },
    services: { stack: { use: fixture("service"), options: { name: "stack", log: "events.jsonl", identity: { version: "1" } } } },
    executors: { executor: { use: fixture("executor"), options: { name: "executor", log: "events.jsonl" } } },
    profiles: { default: { use: fixture("profile") } },
    tests: { task: { services: ["stack"], journeys: [{ id: "task", source: "model.json", select: "task", executor: "executor" }], profiles: [{ id: "default", journeys: { task: "default" } }] } }
  }));
  await assert.rejects(runSuite(configPath), /suite configuration|not owned by Journey Mesh/);
  await assert.rejects(access(join(directory, "events.jsonl")));
  await access(configPath);
  await access(join(directory, "model.json"));
});

test("service keys with traversal characters stay isolated under services/ and never escape into test files", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "journey-service-prefix-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "model.json"), JSON.stringify({ journeys: ["task"] }));
  const evilKey = "../tests/task/files";
  const configPath = join(directory, "mesh.yaml");
  await writeFile(configPath, stringify({
    kind: "suite", outputDir: "results", model: { use: fixture("model") },
    services: { [evilKey]: { use: fixture("service"), options: { name: "evil", log: "events.jsonl", identity: { version: "1" } } } },
    executors: { executor: { use: fixture("executor"), options: { name: "executor", log: "events.jsonl" } } },
    profiles: { default: { use: fixture("profile") } },
    tests: { task: { services: [evilKey], journeys: [{ id: "task", source: "model.json", select: "task", executor: "executor" }], profiles: [{ id: "default", journeys: { task: "default" } }] } }
  }));
  const run = await runSuite(configPath);
  assert.equal(run.ok, true, JSON.stringify(run.errors));
  assert.deepEqual(run.files.map((file) => file.href), ["services/%2E%2E%2Ftests%2Ftask%2Ffiles/evil.identity.json"]);
  await assert.rejects(access(join(directory, "results/tests/task/files/evil.identity.json")));
});

test("hanging observer output() is bounded by timeoutMs without blocking later observers", async () => {
  const started = Date.now();
  const { outputs, errors } = await collectObserverOutputs([
    observer(() => valid("before")),
    { observer: {}, output: () => new Promise(() => {}) },
    observer(() => valid("after"))
  ], result, { timeoutMs: 30 });
  assert.ok(Date.now() - started < 5_000);
  assert.deepEqual(outputs.map((output) => output.id), ["before", "after"]);
  assert.equal(errors.length, 1);
  assert.equal(errors[0]!.name, "TimeoutError");
  assert.match(errors[0]!.message, /Observer\[1\] output exceeded its 30ms timeout/);
});

test("suite observerTimeoutMs bounds executor observer hooks and folds hook failures into TestRecord.observerErrors", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "journey-observer-isolation-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "model.json"), JSON.stringify({ journeys: ["task"] }));
  const executorPath = join(directory, "observing-executor.mjs");
  const observerPath = join(directory, "hanging-observer.mjs");
  const runnerEntry = import.meta.resolve("@openuji/journey-runner");
  await writeFile(executorPath, `
import { dispatchObservers } from ${JSON.stringify(runnerEntry)};
export const journeyMeshPlugin = {
  kind: "executor",
  observationContract: { id: "inline" },
  parse() { return {}; },
  create(_settings, _context, { observers }) {
    return {
      name: "inline-executor",
      createSession({ context }) {
        return {
          start() {},
          openEntry() {},
          async assertState(operation) {
            await dispatchObservers(observers, (obs) => obs.observeOperation?.(operation), {
              hook: "observeOperation:state-asserted",
              signal: context.signal,
              timeoutMs: context.observerTimeoutMs,
              reportError: context.reportObserverError
            });
          },
          performTransition() {},
          recordControlFlow() {},
          close() {}
        };
      }
    };
  }
};
`);
  await writeFile(observerPath, `
export const journeyMeshPlugin = {
  kind: "executor-observer",
  observationContract: { id: "inline" },
  parse(options) { return options; },
  create(options) {
    return {
      observer: {
        name: options.name,
        observeOperation() {
          if (options.hang) return new Promise(() => {});
          if (options.crash) throw new Error("observer hook exploded");
        }
      },
      output() {
        return { id: options.name, kind: "inline", measurements: [], evidence: {}, errors: [] };
      }
    };
  }
};
`);
  const configPath = join(directory, "mesh.yaml");
  await writeFile(configPath, stringify({
    kind: "suite",
    outputDir: "results",
    observerTimeoutMs: 40,
    model: { use: fixture("model") },
    profiles: { default: { use: fixture("profile") } },
    executors: {
      web: {
        use: executorPath,
        observers: [
          { use: observerPath, options: { name: "crashing", crash: true } },
          { use: observerPath, options: { name: "hanging", hang: true } },
          { use: observerPath, options: { name: "healthy" } }
        ]
      }
    },
    tests: {
      task: {
        journeys: [{ id: "task", source: "model.json", select: "task", executor: "web" }],
        profiles: [{ id: "default", journeys: { task: "default" } }]
      }
    }
  }));
  const run = await runSuite(configPath);
  assert.equal(run.ok, false);
  assert.equal(run.tests.length, 1);
  assert.equal(run.tests[0]!.result.ok, true, "functional journey must still pass");
  assert.equal(run.tests[0]!.ok, false, "observer hook failures must fail the test verdict");
  assert.deepEqual(run.tests[0]!.observers.map((item) => item.id), ["crashing", "hanging", "healthy"]);
  assert.equal(run.tests[0]!.observerErrors.length, 2);
  assert.match(run.tests[0]!.observerErrors[0]!.message, /crashing \(observeOperation:state-asserted\): observer hook exploded/);
  assert.match(run.tests[0]!.observerErrors[1]!.message, /hanging \(observeOperation:state-asserted\) exceeded its 40ms timeout/);
});

test("an observer timeout exceeding test.timeoutMs does not cause functional execution to fail", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "journey-observer-budget-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "model.json"), JSON.stringify({ journeys: ["task"] }));
  const executorPath = join(directory, "observing-executor.mjs");
  const observerPath = join(directory, "slow-observer.mjs");
  const runnerEntry = import.meta.resolve("@openuji/journey-runner");
  await writeFile(executorPath, `
import { dispatchObservers } from ${JSON.stringify(runnerEntry)};
export const journeyMeshPlugin = {
  kind: "executor",
  observationContract: { id: "inline" },
  parse() { return {}; },
  create(_settings, _context, { observers }) {
    return {
      name: "inline-executor",
      createSession({ context }) {
        return {
          start() {}, openEntry() {},
          async assertState(operation) {
            await dispatchObservers(observers, (obs) => obs.observeOperation?.(operation), {
              hook: "observeOperation:state-asserted",
              signal: context.externalSignal,
              timeoutMs: context.observerTimeoutMs,
              reportError: context.reportObserverError,
              withoutExecutionTimer: context.withoutExecutionTimer
            });
          },
          performTransition() {}, recordControlFlow() {}, close() {}
        };
      }
    };
  }
};
`);
  await writeFile(observerPath, `
export const journeyMeshPlugin = {
  kind: "executor-observer",
  observationContract: { id: "inline" },
  parse() { return {}; },
  create() {
    return {
      observer: { name: "slow", observeOperation() { return new Promise(() => {}); } },
      output() { return { id: "slow", kind: "inline", measurements: [], evidence: {}, errors: [] }; }
    };
  }
};
`);
  const configPath = join(directory, "mesh.yaml");
  await writeFile(configPath, stringify({
    kind: "suite",
    outputDir: "results",
    observerTimeoutMs: 110,
    model: { use: fixture("model") },
    profiles: { default: { use: fixture("profile") } },
    executors: { web: { use: executorPath, observers: [{ use: observerPath }] } },
    tests: {
      task: {
        timeoutMs: 60,
        journeys: [{ id: "task", source: "model.json", select: "task", executor: "web" }],
        profiles: [{ id: "default", journeys: { task: "default" } }]
      }
    }
  }));
  const run = await runSuite(configPath);
  assert.equal(run.ok, false);
  assert.equal(run.tests[0]!.result.ok, true, "functional journey must pass even when observerTimeoutMs > test.timeoutMs");
  assert.equal(run.tests[0]!.ok, false);
  assert.match(run.tests[0]!.observerErrors[0]!.message, /slow \(observeOperation:state-asserted\) exceeded its 110ms timeout/);
});
