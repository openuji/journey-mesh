import assert from "node:assert/strict";
import test from "node:test";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { contract, nonemptyString, plainObject } from "@openuji/journey-plugin";
import { readRunRecord } from "@openuji/journey-run-record/node";
import { createRuntimeObservable } from "../src/runtime-observable.js";
import { runSuite, validateSuite } from "../src/index.js";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}.mjs`, import.meta.url));
const pluginEntry = import.meta.resolve("@openuji/journey-plugin");

async function workspace(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "journey-contracts-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "model.json"), JSON.stringify({ journeys: ["task"] }));
  return directory;
}

test("preflight fails closed when a plugin exports a phantom contract without parse()", async (t) => {
  const directory = await workspace(t);
  const phantomExecutor = join(directory, "phantom-executor.mjs");
  await writeFile(phantomExecutor, `
export const journeyMeshPlugin = {
  kind: "executor",
  observationContract: { id: "phantom-only" },
  parse: (o) => o,
  create: () => ({ name: "phantom", createSession: () => ({ start() {}, openEntry() {}, assertState() {}, performTransition() {}, recordControlFlow() {} }) })
};`);
  const configPath = join(directory, "mesh.yaml");
  await writeFile(configPath, stringify({
    kind: "suite",
    model: { use: fixture("model") },
    modalitySelectors: { default: { use: fixture("modality-selector") } },
    executors: { web: { use: phantomExecutor } },
    tests: { task: { journeys: [{ id: "task", source: "model.json", select: "task", executor: "web" }], inputModes: [{ id: "default", journeys: { task: "default" } }] } }
  }));
  await assert.rejects(validateSuite(configPath), /must be a valid Contract with a nonempty id and parse\(\) function/);
});

test("runtime contract validation rejects a service returning an invalid payload or undeclared output and releases acquired services", async (t) => {
  const directory = await workspace(t);
  const badService = join(directory, "bad-service.mjs");
  await writeFile(badService, `
import { appendFile } from "node:fs/promises";
import { sourceIdentityContract, startedService } from ${JSON.stringify(pluginEntry)};
export const journeyMeshPlugin = {
  kind: "service",
  outputs: { identity: sourceIdentityContract },
  parse: (o) => o,
  create(options, context) {
    return {
      name: "bad-service",
      async start() {
        await appendFile(context.resolvePath("events"), "bad-up\\n");
        const release = () => appendFile(context.resolvePath("events"), "bad-down\\n");
        if (options.mode === "undeclared") {
          return startedService({
            identity: { repository: "https://example.test/repo.git", sourceSha: "${"a".repeat(40)}" },
            smuggled: "unexpected"
          }, undefined, release);
        }
        return startedService({ identity: { repository: "not-https", sourceSha: "short" } }, undefined, release);
      }
    };
  }
};`);
  const configPath = join(directory, "mesh.yaml");
  const writeConfig = (mode: string) => writeFile(configPath, stringify({
    kind: "suite",
    model: { use: fixture("model") },
    modalitySelectors: { default: { use: fixture("modality-selector") } },
    executors: { web: { use: fixture("executor"), options: { name: "web", log: "exec.jsonl" } } },
    services: { bad: { use: badService, options: { mode } } },
    tests: { task: { services: ["bad"], journeys: [{ id: "task", source: "model.json", select: "task", executor: "web" }], inputModes: [{ id: "default", journeys: { task: "default" } }] } }
  }));

  await writeConfig("invalid-payload");
  const invalidRun = await runSuite(configPath);
  assert.equal(invalidRun.ok, false);
  assert.match(invalidRun.errors[0]!.message, /services\.bad\.outputs\.identity.*@openuji\/source-identity\/v1/);
  assert.deepEqual((await readFile(join(directory, "events"), "utf8")).trim().split("\n"), ["bad-up", "bad-down"]);

  await writeFile(join(directory, "events"), "");
  await writeConfig("undeclared");
  const undeclaredRun = await runSuite(configPath);
  assert.equal(undeclaredRun.ok, false);
  assert.match(undeclaredRun.errors[0]!.message, /services\.bad produced undeclared output smuggled/);
  assert.deepEqual((await readFile(join(directory, "events"), "utf8")).trim().split("\n"), ["bad-up", "bad-down"]);
});

test("consumer-side contract parser rejects payloads accepted by a looser producer sharing the same contract id", async (t) => {
  const directory = await workspace(t);
  const producer = join(directory, "loose-producer.mjs");
  const consumer = join(directory, "strict-consumer.mjs");
  await writeFile(producer, `
import { contract, startedService } from ${JSON.stringify(pluginEntry)};
const loose = contract("shared/token/v1", (v) => v);
export const journeyMeshPlugin = {
  kind: "service",
  outputs: { data: loose },
  parse: (o) => o,
  create: () => ({ name: "loose", start: async () => startedService({ data: { version: 0 } }) })
};`);
  await writeFile(consumer, `
import { contract, startedService } from ${JSON.stringify(pluginEntry)};
const strict = contract("shared/token/v1", (v) => {
  if (!v || typeof v.version !== "number" || v.version < 1) throw new Error("version must be >= 1");
  return v;
});
export const journeyMeshPlugin = {
  kind: "service",
  inputs: { data: strict },
  parse: (o) => o,
  create: () => ({ name: "strict", start: async () => startedService({}) })
};`);
  const configPath = join(directory, "mesh.yaml");
  await writeFile(configPath, stringify({
    kind: "suite",
    model: { use: fixture("model") },
    modalitySelectors: { default: { use: fixture("modality-selector") } },
    executors: { web: { use: fixture("executor"), options: { name: "web", log: "exec.jsonl" } } },
    services: {
      producer: { use: producer },
      consumer: { use: consumer, inputs: { data: { service: "producer", output: "data" } } }
    },
    tests: { task: { services: ["consumer"], journeys: [{ id: "task", source: "model.json", select: "task", executor: "web" }], inputModes: [{ id: "default", journeys: { task: "default" } }] } }
  }));
  await validateSuite(configPath);
  const run = await runSuite(configPath);
  assert.equal(run.ok, false);
  assert.match(run.errors[0]!.message, /Invalid services\.consumer\.inputs\.data \(shared\/token\/v1\): version must be >= 1/);
});

test("capability contracts reject clients and executor observers missing required protocol members", async (t) => {
  const directory = await workspace(t);
  const badClient = join(directory, "bad-client.mjs");
  await writeFile(badClient, `
import { webClientContract } from ${JSON.stringify(import.meta.resolve("@openuji/journey-platform-web"))};
export const journeyMeshPlugin = {
  kind: "client",
  clientContract: webClientContract,
  parse: (o) => o,
  create: () => ({ name: "broken-client" })
};`);
  const configPath = join(directory, "mesh.yaml");
  await writeFile(configPath, stringify({
    kind: "suite",
    model: { use: fixture("model") },
    modalitySelectors: { default: { use: fixture("modality-selector") } },
    executors: {
      web: {
        use: import.meta.resolve("@openuji/journey-executor-playwright/plugin"),
        client: { use: badClient }
      }
    },
    tests: { task: { journeys: [{ id: "task", source: "model.json", select: "task", executor: "web" }], inputModes: [{ id: "default", journeys: { task: "default" } }] } }
  }));
  await assert.rejects(validateSuite(configPath), /executors\.web\.client failed contract @openuji\/journey-platform-web\/client\/v1.*resolveEntry/);

  const strictObserverContract = join(directory, "strict-exec.mjs");
  const badObserver = join(directory, "bad-obs.mjs");
  await writeFile(strictObserverContract, `
import { contract, interfaceContract } from ${JSON.stringify(pluginEntry)};
export const obsContract = contract("strict-obs/v1", interfaceContract("StrictObs", { requiredStrings: ["name"], requiredMethods: ["observeOperation"] }));
export const journeyMeshPlugin = {
  kind: "executor",
  observationContract: obsContract,
  parse: (o) => o,
  create: () => ({ name: "strict-exec", createSession: () => ({ start() {}, openEntry() {}, assertState() {}, performTransition() {}, recordControlFlow() {} }) })
};`);
  await writeFile(badObserver, `
import { obsContract } from "./strict-exec.mjs";
export const journeyMeshPlugin = {
  kind: "executor-observer",
  observationContract: obsContract,
  parse: (o) => o,
  create: () => ({ observer: { name: "incomplete" }, output: () => ({ id: "incomplete", kind: "strict", measurements: [], evidence: {}, errors: [] }) })
};`);
  await writeFile(configPath, stringify({
    kind: "suite",
    model: { use: fixture("model") },
    modalitySelectors: { default: { use: fixture("modality-selector") } },
    executors: { web: { use: strictObserverContract, observers: [{ use: badObserver }] } },
    tests: { task: { journeys: [{ id: "task", source: "model.json", select: "task", executor: "web" }], inputModes: [{ id: "default", journeys: { task: "default" } }] } }
  }));
  const run = await runSuite(configPath);
  assert.equal(run.ok, false);
  assert.match(run.errors[0]!.message, /executors\.web\.observers\[0\] failed contract strict-obs\/v1.*observeOperation/);
});

test("runtime observation topics validate payloads on publish and reject phantom topics", async () => {
  const observable = createRuntimeObservable(1000);
  const strictTopic = contract<{ phase: string }>("test/strict", (value) => {
    const item = plainObject(value, "test/strict");
    return Object.freeze({ phase: nonemptyString(item.phase, "phase") });
  });
  let received = 0;
  observable.source.subscribe(strictTopic, () => { received++; }, { name: "listener" });
  await observable.publisher("svc").publish(strictTopic, { phase: "" });
  assert.equal(received, 0);
  assert.equal(observable.failures.length, 1);
  assert.equal(observable.failures[0]!.observer, "publisher");
  assert.match(observable.failures[0]!.message, /Invalid observation: phase must be a nonempty string/);

  assert.throws(
    () => observable.source.subscribe({ id: "phantom" } as never, () => {}, { name: "bad" }),
    /must be a valid Contract/
  );
  observable.close();
});

test("host rejects secret/path provenance and sanitizes persisted error stacks, credentials, and host roots", async (t) => {
  const directory = await workspace(t);
  const leakyService = join(directory, "leaky-service.mjs");
  await writeFile(leakyService, `
import { appendFile } from "node:fs/promises";
import { startedService } from ${JSON.stringify(pluginEntry)};
export const journeyMeshPlugin = {
  kind: "service",
  parse: (o) => o,
  create(options, context) {
    return {
      name: "leaky",
      async start() {
        await appendFile(context.resolvePath("events"), "up\\n");
        const release = () => appendFile(context.resolvePath("events"), "down\\n");
        if (options.failWithSecrets) {
          throw new Error("Request to https://admin:s3cr3t@example.test failed at " + context.resolvePath("secret.env") + " while checking /home/files and Reset password");
        }
        return startedService({}, options.provenance, release);
      }
    };
  }
};`);
  const configPath = join(directory, "mesh.yaml");
  const writeConfig = (serviceOptions: Record<string, unknown>) => writeFile(configPath, stringify({
    kind: "suite",
    outputDir: "results",
    model: { use: fixture("model") },
    modalitySelectors: { default: { use: fixture("modality-selector") } },
    executors: { web: { use: fixture("executor"), options: { name: "web", log: "exec.jsonl" } } },
    services: { leaky: { use: leakyService, options: serviceOptions } },
    tests: { task: { services: ["leaky"], journeys: [{ id: "task", source: "model.json", select: "task", executor: "web" }], inputModes: [{ id: "default", journeys: { task: "default" } }] } }
  }));

  await writeConfig({ provenance: { api_key: "super-secret" } });
  const secretProvRun = await runSuite(configPath);
  assert.equal(secretProvRun.ok, false);
  assert.deepEqual(secretProvRun.provenance, {});
  assert.match(secretProvRun.errors[0]!.message, /forbidden secret or runtime-path key/);
  assert.deepEqual((await readFile(join(directory, "events"), "utf8")).trim().split("\n"), ["up", "down"]);

  await writeConfig({ failWithSecrets: true });
  const leakyErrRun = await runSuite(configPath);
  assert.equal(leakyErrRun.ok, false);
  const rawRunJson = await readFile(join(directory, "results/run.json"), "utf8");
  assert.equal(rawRunJson.includes("s3cr3t"), false);
  assert.equal(rawRunJson.includes(directory), false);
  assert.equal(rawRunJson.includes('"stack"'), false);
  assert.match(rawRunJson, /https:\/\/\[redacted\]@example\.test/);
  assert.match(rawRunJson, /\/home\/files/);
  assert.match(rawRunJson, /Reset password/);
  const reloaded = await readRunRecord(join(directory, "results"));
  assert.equal(reloaded.ok, false);
  await assert.rejects(access(join(directory, "results/secret.env")));
});
