import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { contract } from "@openuji/journey-plugin";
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

test("optional contract parse() rejects invalid service outputs while still releasing the acquired service", async (t) => {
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
        if (options.malformedOutputs) {
          return { outputs: null, release };
        }
        return startedService({ identity: { repository: "not-https", sourceSha: "short" } }, undefined, release);
      }
    };
  }
};`);
  const configPath = join(directory, "mesh.yaml");
  const writeConfig = (options: Record<string, unknown>) => writeFile(configPath, stringify({
    kind: "suite",
    model: { use: fixture("model") },
    modalitySelectors: { default: { use: fixture("modality-selector") } },
    executors: { web: { use: fixture("executor"), options: { name: "web", log: "exec.jsonl" } } },
    services: { bad: { use: badService, options } },
    tests: { task: { services: ["bad"], journeys: [{ id: "task", source: "model.json", select: "task", executor: "web" }], inputModes: [{ id: "default", journeys: { task: "default" } }] } }
  }));

  await writeConfig({});
  const invalidRun = await runSuite(configPath);
  assert.equal(invalidRun.ok, false);
  assert.match(invalidRun.errors[0]!.message, /services\.bad\.outputs\.identity.*@openuji\/source-identity\/v1/);
  assert.deepEqual((await readFile(join(directory, "events"), "utf8")).trim().split("\n"), ["bad-up", "bad-down"]);

  // A returned lease with a valid release() but malformed outputs must still be released without leaking.
  await writeFile(join(directory, "events"), "");
  await writeConfig({ malformedOutputs: true });
  const malformedRun = await runSuite(configPath);
  assert.equal(malformedRun.ok, false);
  assert.match(malformedRun.errors[0]!.message, /did not return an acquisition handle/);
  assert.deepEqual((await readFile(join(directory, "events"), "utf8")).trim().split("\n"), ["bad-up", "bad-down"]);
});

test("consumer-side optional contract parse() validates inputs even when producer uses id-only contract", async (t) => {
  const directory = await workspace(t);
  const producer = join(directory, "loose-producer.mjs");
  const consumer = join(directory, "strict-consumer.mjs");
  await writeFile(producer, `
import { contract, startedService } from ${JSON.stringify(pluginEntry)};
const loose = contract("shared/token/v1");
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

test("runtime observation topics run optional parse() on publish and record invalid payloads as diagnostics", async () => {
  const observable = createRuntimeObservable(1000);
  const strictTopic = contract<{ phase: string }>("test/strict", (value) => {
    const item = value as { phase?: unknown } | null;
    if (!item || typeof item.phase !== "string" || !item.phase) throw new Error("phase must be a nonempty string");
    return Object.freeze({ phase: item.phase });
  });
  let received = 0;
  observable.source.subscribe(strictTopic, () => { received++; }, { name: "listener" });
  await observable.publisher("svc").publish(strictTopic, { phase: "" });
  assert.equal(received, 0);
  assert.equal(observable.failures.length, 1);
  assert.equal(observable.failures[0]!.observer, "publisher");
  assert.match(observable.failures[0]!.message, /Invalid observation: phase must be a nonempty string/);
  observable.close();
});

test("published run records strip stack traces from persisted errors", async (t) => {
  const directory = await workspace(t);
  const configPath = join(directory, "mesh.yaml");
  await writeFile(configPath, stringify({
    kind: "suite",
    outputDir: "results",
    model: { use: fixture("model") },
    modalitySelectors: { default: { use: fixture("modality-selector") } },
    executors: { web: { use: fixture("executor"), options: { name: "web", log: "exec.jsonl", fail: "task" } } },
    tests: { task: { journeys: [{ id: "task", source: "model.json", select: "task", executor: "web" }], inputModes: [{ id: "default", journeys: { task: "default" } }] } }
  }));
  const run = await runSuite(configPath);
  assert.equal(run.ok, false);
  const rawTestJson = await readFile(join(directory, "results/tests/task/run.json"), "utf8");
  assert.equal(rawTestJson.includes('"stack"'), false);
  assert.match(rawTestJson, /Fixture state failure/);
});
