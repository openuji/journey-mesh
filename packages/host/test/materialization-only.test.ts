import assert from "node:assert/strict";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { stringify } from "yaml";
import { keyboardInputModalityId, nextStopMoveKindId, touchInputModalityId, type JourneyPlanOperation, type RequiredMovement } from "@journey-mesh/execution-model";
import { contextSteps } from "@journey-mesh/plugin";
import { loadSuiteModel } from "../src/assemble.js";
import { loadSuiteConfig } from "../src/config/load.js";
import { runSuite, validateSuite } from "../src/index.js";
import { inputModeFingerprints, testFingerprints } from "../src/materialisation/compatibility.js";
import { openTest } from "../src/materialisation/materialise.js";
import { newRecord, pathOf, publication } from "../src/materialisation/record.js";
import { pluginContext, preflightArtifacts } from "../src/plugins/context.js";
import { pluginLoader } from "../src/plugins/loader.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}.mjs`, import.meta.url));
const vertex = { id: "task", type: "State" };

/** A transition without declared `observation`, performed through a keyboard or touch materialization. */
const unobservedMove = {
  id: "open", sequence: 0, kind: "transition", actorId: "actor", touchpointId: "touchpoint",
  entry: { id: "entry", stateId: vertex.id }, entryBinding: { id: "binding", value: "2" },
  transition: { id: "open", from: vertex.id, to: vertex.id }, from: vertex, to: vertex, effects: [],
  interaction: {
    kind: "input",
    requiredInputModalityProfiles: [],
    materializations: [
      { id: "by-keyboard", transitionId: "open", modality: { id: keyboardInputModalityId },
        steps: [{ id: "tab", kind: "move", moveKind: { id: nextStopMoveKindId, type: "focus" } }] },
      { id: "by-touch", transitionId: "open", modality: { id: touchInputModalityId }, steps: [{ id: "tap", kind: "activation" }] }
    ]
  }
};

/** An observable transition with required InputModalityProfiles for keyboard and touch. */
const observedConstrained = {
  ...unobservedMove,
  interaction: {
    kind: "input",
    requiredInputModalityProfiles: [
      { id: "p-kb", modalities: [{ id: keyboardInputModalityId }] },
      { id: "p-touch", modalities: [{ id: touchInputModalityId }] }
    ],
    materializations: unobservedMove.interaction.materializations
  },
  observation: {
    surface: { id: "urn:surface:open" },
    event: { id: "urn:event:activate" },
    bindings: [{
      id: "b-open", surfaceId: "urn:surface:open", eventId: "urn:event:activate",
      requiredInputModalityProfiles: [],
      locators: [{ id: "l-open", role: "button", accessibleName: "Open", features: [], contexts: [] }]
    }]
  }
};

async function suite(t: test.TestContext, operations: unknown[], executor: Record<string, unknown>, modalityPreference: string[], canonicalId?: string) {
  const directory = await mkdtemp(join(tmpdir(), "journey-materialization-only-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "plan.json"), JSON.stringify(operations));
  const path = join(directory, "mesh.yaml");
  await writeFile(path, stringify({
    kind: "suite",
    model: { use: fixture("plan-model") },
    services: { stack: { use: fixture("service"), options: { name: "stack", log: "events.jsonl" } } },
    executors: { web: executor },
    modalitySelectors: {
      preferred: { use: resolve(root, "packages/modality-selectors/src/plugin.ts"), options: { id: "preferred", modalityPreference } }
    },
    tests: {
      task: {
        services: ["stack"],
        ...(canonicalId ? { materialisation: "generated/task.json" } : {}),
        journeys: [{ id: "task", source: "plan.json", select: "task", executor: "web" }],
        inputModes: [{ id: "preferred", journeys: { task: "preferred" } }]
      }
    }
  }));
  if (canonicalId) {
    const loaded = await loadSuiteConfig(path);
    const plugins = pluginLoader(loaded.path, loaded.env);
    const compiler = await loadSuiteModel(loaded, plugins, "materialise");
    const open = await openTest(loaded.config.tests[0]!, loaded, plugins, compiler);
    const document = JSON.stringify({ testId: "task" });
    const record = newRecord({
      test: "task",
      fingerprints: await testFingerprints(open),
      policies: open.executors.map(({ name, component }) => ({ executor: name, ...component.materialisation!.inputs.policy })),
      path: pathOf(open.steps),
      inputModes: [{
        id: "preferred",
        fingerprints: inputModeFingerprints(loaded, open.fixtures.selectorRecipes, open.test.inputModes[0]!),
        operations: [{ operation: "task/open", canonical: canonicalId, fallbacks: [], expectedStart: "start", actualPosition: "start", result: { kind: "performed" } }]
      }]
    });
    for (const write of publication(join(directory, "generated/task.json"), document, record)) await write();
  }
  return { path, serviceLog: join(directory, "events.jsonl") };
}

const playwright = {
  use: resolve(root, "packages/executor-playwright/src/plugin.ts"),
  client: { use: fixture("example-vendor-web-client"), options: { baseURL: "https://moodle.example" } }
};

test("a transition with a malformed observation fails at the compile boundary before any service starts", async (t) => {
  const malformed = { ...unobservedMove, observation: null };
  const { path, serviceLog } = await suite(t, [malformed], { use: fixture("materialising-executor"), options: { name: "web", log: "events.jsonl" } }, [keyboardInputModalityId], "by-keyboard");
  const expected = /Journey task: Transition operation open has an observation that is not an object/;
  await assert.rejects(validateSuite(path), expected);
  await assert.rejects(runSuite(path), expected);
  await assert.rejects(access(serviceLog), "no service started");
});

test("preflight rejects an input mode whose selected decision the routed executor does not perform, with or without observation", async (t) => {
  // Playwright performs the keyboard materialization, so both transitions pass operation-level validation;
  // selecting touch fails in host preflight before any service starts.
  for (const operation of [unobservedMove, observedConstrained]) {
    const { path, serviceLog } = await suite(t, [operation], playwright, [touchInputModalityId], "by-touch");
    const expected = /Playwright executor does not support input modality urn:openuji:input:touch/;
    await assert.rejects(validateSuite(path), expected);
    await assert.rejects(runSuite(path), expected);
    await assert.rejects(access(serviceLog), "no service started");
  }
});

test("preflight accepts an input mode whose selected decision the routed executor performs", async (t) => {
  for (const operation of [unobservedMove, observedConstrained]) {
    const { path } = await suite(t, [operation], playwright, [keyboardInputModalityId], "by-keyboard");
    assert.deepEqual(await validateSuite(path), { tests: ["task"] });
  }
});

test("pluginContext projects operations and requirements from one ordered path, preserving sequence, provenance and aliases", () => {
  const s0: JourneyPlanOperation = {
    id: "j/s0", sequence: 0, kind: "state", segment: "j", actorId: "a", touchpointId: "t", entry: { id: "e", stateId: "s0" },
    state: { id: "s0" }, surface: { id: "sf0" }, target: { bindings: [], expectedMatchCount: 1, observation: { stateId: "s0", surfaceId: "sf0", expectedMatchCount: 1, bindings: [] } },
    source: { references: { originalOperationId: "s0" } }
  };
  const r1: RequiredMovement = {
    id: "j/t1", sequence: 1, kind: "required-movement", segment: "j", actorId: "a", touchpointId: "t", entry: { id: "e", stateId: "s0" },
    transition: { id: "t1", from: "s0", to: "s2" }, from: { id: "s0", type: "State" }, to: { id: "s2", type: "State" },
    effects: [], requiredInputModalityProfiles: [], sourceStates: ["s0"],
    source: { references: { originalOperationId: "t1" } }
  };
  const s2: JourneyPlanOperation = { ...s0, id: "j/s2", sequence: 2, state: { id: "s2" } };
  // @ts-expect-error -- RequiredMovement is disjoint from JourneyPlanOperation.
  const _disjoint: JourneyPlanOperation = r1;
  void _disjoint;

  const segments = new Map([["j", { id: "j", executor: "web", journeyId: "j", source: "j.json", aliases: { start: "j/s0", go: "j/t1" } }]]);
  const ctx = pluginContext({ configPath: "/mesh.yaml", env: {}, testId: "t", artifacts: preflightArtifacts, steps: [s0, r1, s2], segments, mode: "materialise" });
  assert.deepEqual(ctx.operations.map((o) => [o.id, o.sequence, o.segment]), [["j/s0", 0, "j"], ["j/s2", 2, "j"]]);
  assert.deepEqual(ctx.requirements.map((r) => [r.id, r.sequence, r.segment, r.source?.references?.originalOperationId]), [["j/t1", 1, "j", "t1"]]);
  assert.deepEqual(contextSteps(ctx).map((s) => s.id), ["j/s0", "j/t1", "j/s2"]);
  assert.equal(ctx.resolveOperation("j.start").id, "j/s0");
  assert.throws(() => ctx.resolveOperation("j.go"), /unresolved interaction requirement/);
});

test("normal test preflight never invokes materialisation providers and never regenerates missing expectations", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "journey-no-provider-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const spyExec = join(directory, "spy-exec.mjs");
  const flagFile = join(directory, "provider-called");
  await writeFile(spyExec, `
import { writeFileSync } from "node:fs";
import { journeyMeshPlugin as base } from ${JSON.stringify(fixture("materialising-executor"))};
export const journeyMeshPlugin = {
  ...base,
  validateOperations(_s, context) {
    if (context.mode === "test" && context.requirements.length) throw new Error("unexpected requirement in test validateOperations");
  },
  materialisation: {
    ...base.materialisation,
    create(...args) {
      if (process.env.SPY_FORBID_PROVIDER === "1") { writeFileSync(${JSON.stringify(flagFile)}, "called"); throw new Error("provider invoked in test mode"); }
      return base.materialisation.create(...args);
    }
  }
};
`);
  const { path } = await suite(t, [observedConstrained], { use: spyExec, options: { name: "web", log: "events.jsonl" } }, [keyboardInputModalityId], "by-keyboard");
  process.env.SPY_FORBID_PROVIDER = "1";
  try {
    assert.deepEqual(await validateSuite(path), { tests: ["task"] });
    const run = await runSuite(path);
    assert.equal(run.ok, true, JSON.stringify(run.errors));
    await assert.rejects(access(flagFile), "materialisation provider must never be created during test execution");
  } finally {
    delete process.env.SPY_FORBID_PROVIDER;
  }

  // Missing generated file fails validateSuite without writing the file.
  const missingDir = await mkdtemp(join(tmpdir(), "journey-missing-mat-"));
  t.after(() => rm(missingDir, { recursive: true, force: true }));
  await writeFile(join(missingDir, "plan.json"), JSON.stringify([observedConstrained]));
  const missingCfg = join(missingDir, "mesh.yaml");
  await writeFile(missingCfg, stringify({
    kind: "suite", model: { use: fixture("plan-model") },
    executors: { web: { use: fixture("materialising-executor"), options: { name: "web", log: "e.jsonl" } } },
    modalitySelectors: { p: { use: resolve(root, "packages/modality-selectors/src/plugin.ts"), options: { id: "p", modalityPreference: [keyboardInputModalityId] } } },
    tests: { task: { materialisation: "generated/missing.json", journeys: [{ id: "task", source: "plan.json", select: "task", executor: "web" }], inputModes: [{ id: "p", journeys: { task: "p" } }] } }
  }));
  await assert.rejects(validateSuite(missingCfg), /There is no materialisation/);
  await assert.rejects(access(join(missingDir, "generated/missing.json")), "validateSuite must not create missing materialisation");
});
