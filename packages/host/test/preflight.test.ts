import assert from "node:assert/strict";
import test from "node:test";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { loadSuiteModel } from "../src/assemble.js";
import { loadSuiteConfig } from "../src/config/load.js";
import { executeSuite, prepareSuite, runSuite, validateSuite } from "../src/index.js";
import { suiteRecipe } from "../src/execute.js";
import { inputModeFingerprints, testFingerprints } from "../src/materialisation/compatibility.js";
import { openTest } from "../src/materialisation/materialise.js";
import { newRecord, pathOf, publication } from "../src/materialisation/record.js";
import { pluginLoader } from "../src/plugins/loader.js";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}.mjs`, import.meta.url));

async function createTimeoutSuite(t: test.TestContext, timeoutMs: unknown, extra: Record<string, unknown> = {}) {
  const directory = await mkdtemp(join(tmpdir(), "journey-preflight-timeout-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "mesh.yaml");
  await writeFile(join(directory, "model.json"), JSON.stringify({ journeys: ["task"] }));
  await writeFile(path, stringify({
    kind: "suite",
    ...extra,
    model: { use: fixture("model") },
    services: { stack: { use: fixture("service"), options: { name: "stack", log: "events.jsonl" } } },
    executors: { web: { use: fixture("executor"), options: { name: "web", log: "events.jsonl" } } },
    modalitySelectors: { default: { use: fixture("modality-selector") } },
    tests: {
      task: {
        services: ["stack"],
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        journeys: [{ id: "task", source: "model.json", select: "task", executor: "web" }],
        inputModes: [{ id: "default", journeys: { task: "default" } }]
      }
    }
  }));
  return { directory, path };
}

test("invalid test timeoutMs fails preflight before any service starts", async (t) => {
  for (const invalid of [-10, 0, 1.5, "not-a-number", 2_147_483_648, "${MISSING_TIMEOUT}"]) {
    const suite = await createTimeoutSuite(t, invalid);
    await assert.rejects(validateSuite(suite.path), /timeout|positive|Missing environment variable/i);
    await assert.rejects(runSuite(suite.path), /timeout|positive|Missing environment variable/i);
    await assert.rejects(access(join(suite.directory, "events.jsonl")));
  }
});

test("runtimeObserverTimeoutMs exceeding 32-bit timer range fails preflight", async (t) => {
  const suite = await createTimeoutSuite(t, 5_000, { runtimeObserverTimeoutMs: 2_147_483_648 });
  await assert.rejects(validateSuite(suite.path), /runtimeObserverTimeoutMs/);
});

test("invalid observerTimeoutMs and cleanupTimeoutMs fail preflight before any service starts", async (t) => {
  for (const field of ["observerTimeoutMs", "cleanupTimeoutMs"] as const) {
    for (const invalid of [0, -5, 1.5, "soon", 2_147_483_648]) {
      const suite = await createTimeoutSuite(t, 5_000, { [field]: invalid });
      await assert.rejects(validateSuite(suite.path), new RegExp(field));
      await assert.rejects(access(join(suite.directory, "events.jsonl")));
    }
  }
});

test("operation-aware executor parse() receives consistent scoped operations and runs once across prepare and repeated executions", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "journey-preflight-recipe-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const pluginPath = join(directory, "op-aware-executor.mjs");
  const counterKey = "__journeyMeshPreflightCounts";
  const counts = { parse: 0, create: 0 };
  (globalThis as Record<string, unknown>)[counterKey] = counts;

  await writeFile(pluginPath, `
export const journeyMeshPlugin = {
  kind: "executor",
  observationContract: { id: "fixture" },
  parse(options, context) {
    globalThis.${counterKey}.parse++;
    const resolved = context.resolveOperation(options.target);
    return { targetId: resolved.id };
  },
  create(settings, context) {
    globalThis.${counterKey}.create++;
    const runNumber = globalThis.${counterKey}.create;
    return {
      name: "op-aware",
      createSession() {
        return {
          async start() {
            await context.artifacts.write({
              name: "marker.json",
              data: JSON.stringify({ runNumber, targetId: settings.targetId }),
              contentType: "application/json"
            });
          },
          openEntry() {},
          assertState() {},
          performTransition() {},
          recordControlFlow() {},
          close() {}
        };
      }
    };
  }
};
`);

  await writeFile(join(directory, "model.json"), JSON.stringify({ journeys: ["task"] }));
  const configPath = join(directory, "mesh.yaml");
  await writeFile(configPath, stringify({
    kind: "suite",
    model: { use: fixture("model") },
    executors: {
      opAware: { use: pluginPath, options: { target: "task.goal" } }
    },
    modalitySelectors: { default: { use: fixture("modality-selector") } },
    tests: {
      check: {
        timeoutMs: 5_000,
        journeys: [{
          id: "task",
          source: "model.json",
          select: "task",
          executor: "opAware",
          operations: { goal: "same-operation-id" }
        }],
        inputModes: [{ id: "default", journeys: { task: "default" } }]
      }
    }
  }));

  try {
    const prepared = await prepareSuite(configPath);
    assert.equal(counts.parse, 1);
    assert.equal(counts.create, 0);
    assert.deepEqual(Object.keys(prepared), ["outputDir"]);
    assert.equal(suiteRecipe(prepared).tests[0].timeoutMs, 5_000);
    assert.equal("artifacts" in suiteRecipe(prepared), false);
    // @ts-expect-error only prepareSuite can issue an executable handle
    await assert.rejects(executeSuite({ outputDir: prepared.outputDir }), /A prepared suite must come from prepareSuite/);

    const firstDir = join(directory, "run-1");
    const secondDir = join(directory, "run-2");
    const first = await executeSuite(prepared, { outputDir: firstDir });
    const second = await executeSuite(prepared, { outputDir: secondDir });
    assert.equal(first.ok, true, JSON.stringify(first.errors));
    assert.equal(second.ok, true, JSON.stringify(second.errors));
    assert.equal(counts.parse, 1);
    assert.equal(counts.create, 2);
    const expectedTargetId = "task/same-operation-id";
    assert.deepEqual(
      JSON.parse(await readFile(join(firstDir, first.tests[0].files[0].href), "utf8")),
      { runNumber: 1, targetId: expectedTargetId }
    );
    assert.deepEqual(
      JSON.parse(await readFile(join(secondDir, second.tests[0].files[0].href), "utf8")),
      { runNumber: 2, targetId: expectedTargetId }
    );
  } finally {
    delete (globalThis as Record<string, unknown>)[counterKey];
  }
});

test("a test whose plan declares effects fails preflight without an environment, before any service starts", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "journey-preflight-effects-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const modelPath = join(directory, "effect-model.mjs");
  await writeFile(join(directory, "model.json"), "{}");
  await writeFile(modelPath, `
const vertex = { id: "task", type: "State" };
export const journeyMeshPlugin = {
  kind: "model",
  parse() {},
  create() {
    return {
      resolveOperation(plan, selector) { return plan.operations.find((op) => op.id === selector); },
      async compile() {
        return { id: "effect-plan", operations: [{
          id: "submit", sequence: 0, kind: "transition", actorId: "actor", touchpointId: "touchpoint",
          entry: { id: "entry", stateId: vertex.id }, entryBinding: { id: "binding", value: "value" },
          transition: { id: "submit", from: vertex.id, to: vertex.id }, from: vertex, to: vertex,
          interaction: { kind: "none" },
          observation: { surface: { id: "surface" }, event: { id: "event" }, bindings: [] },
          effects: [{ id: "urn:effect:saved", producedRefs: [], consumedRefs: [], produced: [], consumed: [] }]
        }] };
      }
    };
  }
};
`);
  const path = join(directory, "mesh.yaml");
  await writeFile(path, stringify({
    kind: "suite",
    model: { use: modelPath },
    services: { stack: { use: fixture("service"), options: { name: "stack", log: "events.jsonl" } } },
    executors: { web: { use: fixture("executor"), options: { name: "web", log: "events.jsonl" } } },
    modalitySelectors: { default: { use: fixture("modality-selector") } },
    tests: {
      task: {
        services: ["stack"],
        journeys: [{ id: "task", source: "model.json", select: "task", executor: "web" }],
        inputModes: [{ id: "default", journeys: { task: "default" } }]
      }
    }
  }));
  const expected = /tests\.task declares effects urn:effect:saved but has no environment to verify them/;
  await assert.rejects(validateSuite(path), expected);
  await assert.rejects(runSuite(path), expected);
  await assert.rejects(access(join(directory, "events.jsonl")));
});

test("a custom environment without verifiedEffects fails preflight for modeled effects before any service starts", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "journey-preflight-custom-env-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const modelPath = join(directory, "effect-model.mjs");
  const envPath = join(directory, "unverified-env.mjs");
  await writeFile(join(directory, "model.json"), "{}");
  await writeFile(modelPath, `
const vertex = { id: "task", type: "State" };
export const journeyMeshPlugin = {
  kind: "model",
  parse() {},
  create() {
    return {
      resolveOperation(plan, selector) { return plan.operations.find((op) => op.id === selector); },
      async compile() {
        return { id: "effect-plan", operations: [{
          id: "submit", sequence: 0, kind: "transition", actorId: "actor", touchpointId: "touchpoint",
          entry: { id: "entry", stateId: vertex.id }, entryBinding: { id: "binding", value: "value" },
          transition: { id: "submit", from: vertex.id, to: vertex.id }, from: vertex, to: vertex,
          interaction: { kind: "none" },
          observation: { surface: { id: "surface" }, event: { id: "event" }, bindings: [] },
          effects: [{ id: "urn:effect:saved", producedRefs: [], consumedRefs: [], produced: [], consumed: [] }]
        }] };
      }
    };
  }
};
`);
  await writeFile(envPath, `
export const journeyMeshPlugin = {
  kind: "environment",
  parse(options) { return options; },
  create() {
    return {
      async verifyEffect() {}
    };
  }
};
`);
  const path = join(directory, "mesh.yaml");
  await writeFile(path, stringify({
    kind: "suite",
    model: { use: modelPath },
    services: { stack: { use: fixture("service"), options: { name: "stack", log: "events.jsonl" } } },
    executors: { web: { use: fixture("executor"), options: { name: "web", log: "events.jsonl" } } },
    modalitySelectors: { default: { use: fixture("modality-selector") } },
    tests: {
      task: {
        services: ["stack"],
        environment: { use: envPath },
        journeys: [{ id: "task", source: "model.json", select: "task", executor: "web" }],
        inputModes: [{ id: "default", journeys: { task: "default" } }]
      }
    }
  }));
  const expected = /tests\.task\.environment: No verifier for modeled effect urn:effect:saved/;
  await assert.rejects(validateSuite(path), expected);
  await assert.rejects(runSuite(path), expected);
  await assert.rejects(access(join(directory, "events.jsonl")));
});

test("a modality selector that chooses an undeclared TransitionMaterialization fails preflight before any service starts", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "journey-preflight-selector-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "model.json"), "{}");
  await writeFile(join(directory, "materialized-model.mjs"), `
const vertex = { id: "task", type: "State" };
const modality = { id: "observability:pointer" };
const op = {
  id: "open", sequence: 0, kind: "transition", actorId: "actor", touchpointId: "touchpoint",
  entry: { id: "entry", stateId: vertex.id }, entryBinding: { id: "binding", value: "value" },
  transition: { id: "open", from: vertex.id, to: vertex.id }, from: vertex, to: vertex,
  interaction: {
    kind: "input",
    requiredInputModalityProfiles: [{ id: "profile", modalities: [modality] }],
    materializations: [{ id: "declared", transitionId: "open", modality, steps: [] }]
  },
  observation: { surface: { id: "surface" }, event: { id: "event" }, bindings: [] },
  effects: []
};
export const journeyMeshPlugin = {
  kind: "model",
  parse() {},
  create() {
    return {
      resolveOperation(plan, selector) { return plan.operations.find((item) => item.id === selector); },
      async compile() { return { id: "selector-plan", operations: [op] }; },
      materialisation: {
        version: "selector-model/1",
        async resolvePath() {
          const { interaction, ...rest } = op;
          return { id: "selector-plan", steps: [{ ...rest, kind: "required-movement", requiredInputModalityProfiles: interaction.requiredInputModalityProfiles, sourceStates: [vertex.id] }] };
        },
        async complete() { return op; },
        async write() { return "{}"; },
        async digest() { return "fixed-digest"; }
      }
    };
  }
};
`);
  await writeFile(join(directory, "inventing-selector.mjs"), `
const modality = { id: "observability:pointer" };
export const journeyMeshPlugin = {
  kind: "modality-selector", parse() { return {}; },
  create() {
    return {
      id: "inventing",
      selectInputModality: () => ({ inputModeId: "inventing", inputModalityProfile: { id: "profile", modalities: [modality] }, modality,
        materialization: { id: "invented", transitionId: "open", modality, steps: [] } })
    };
  }
};
`);
  const path = join(directory, "mesh.yaml");
  await writeFile(path, stringify({
    kind: "suite",
    model: { use: join(directory, "materialized-model.mjs") },
    services: { stack: { use: fixture("service"), options: { name: "stack", log: "events.jsonl" } } },
    executors: { web: { use: fixture("materialising-executor"), options: { name: "web", log: "events.jsonl" } } },
    modalitySelectors: { inventing: { use: join(directory, "inventing-selector.mjs") } },
    tests: {
      task: {
        services: ["stack"],
        materialisation: "generated/task.json",
        journeys: [{ id: "task", source: "model.json", select: "task", executor: "web" }],
        inputModes: [{ id: "default", journeys: { task: "inventing" } }]
      }
    }
  }));
  const loaded = await loadSuiteConfig(path);
  const plugins = pluginLoader(loaded.path, loaded.env);
  const compiler = await loadSuiteModel(loaded, plugins, "materialise");
  const open = await openTest(loaded.config.tests[0]!, loaded, plugins, compiler);
  const record = newRecord({
    test: "task",
    fingerprints: await testFingerprints(open),
    policies: open.executors.map(({ name, component }) => ({ executor: name, ...component.materialisation!.inputs.policy })),
    path: pathOf(open.steps),
    inputModes: [{
      id: "default",
      fingerprints: inputModeFingerprints(loaded, open.fixtures.selectorRecipes, open.test.inputModes[0]!),
      operations: [{ operation: "task/open", canonical: "declared", fallbacks: [], expectedStart: "start", actualPosition: "start", result: { kind: "performed" } }]
    }]
  });
  for (const write of publication(join(directory, "generated/task.json"), "{}", record)) await write();
  const expected = /TransitionMaterialization invented, which the transition does not declare/;
  await assert.rejects(validateSuite(path), expected);
  await assert.rejects(runSuite(path), expected);
  await assert.rejects(access(join(directory, "events.jsonl")), "no service started");
});
