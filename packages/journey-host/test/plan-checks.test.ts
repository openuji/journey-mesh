// Host-level plan-check tests: composition prefixing, single-observer preflight per segment executor,
// unauthorized observer rejection, multi-mode verdicts, missing responsible observer diagnostics (F7),
// discovery mode without observers, and byte-identical plans without checks.
import assert from "node:assert/strict";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { readRunRecord } from "@openuji/journey-run-record/node";
import { executeSuite, prepareSuite, runSuite, validateSuite } from "../src/index.js";
import { preparedSuite, suiteRecipe } from "../src/execute.js";

const packages = fileURLToPath(new URL("../../", import.meta.url));
const ujgModel = join(packages, "journey-model-ujg/src/plugin.ts");
const focusExtension = join(packages, "journey-focus/src/extension.ts");
const dialogFixture = join(packages, "journey-model-ujg/test/fixtures/ed/executable/dialog.yamlld");
const websiteFixture = join(packages, "journey-model-ujg/test/fixtures/ed/executable/website.yamlld");
const serviceFixture = fileURLToPath(new URL("./fixtures/service.mjs", import.meta.url));
const modalityPlugin = join(packages, "journey-modality-selectors/src/plugin.ts");

async function writeCheckModules(directory: string) {
  const runnerEntry = import.meta.resolve("@openuji/journey-runner");
  const executorPath = join(directory, "check-executor.mjs");
  const observerPath = join(directory, "check-observer.mjs");
  await writeFile(executorPath, `
import { dispatchObservers } from ${JSON.stringify(runnerEntry)};
export const journeyMeshPlugin = {
  kind: "executor",
  observationContract: { id: "check-fixture" },
  parse(options) { return options; },
  create(_settings, _context, { observers }) {
    return {
      name: "check-executor",
      createSession({ context }) {
        return {
          start() {}, openEntry() {},
          async assertState(operation) {
            await dispatchObservers(observers, (obs) => obs.observeOperation?.({ execution: { runId: context.runId, executionId: context.executionId, inputMode: context.inputMode, plan: context.plan }, operation }), {
              ...context.observerDispatch, hook: "observeOperation:state-asserted"
            });
          },
          performTransition() {}, recordControlFlow() {}, close() {}
        };
      }
    };
  },
  discovery: {
    create() {
      return {
        name: "check-executor-discovery",
        createSession() { return { start() {}, openEntry() {}, assertState() {}, performTransition() {}, recordControlFlow() {}, close() {} }; }
      };
    }
  }
};
`);
  await writeFile(observerPath, `
export const journeyMeshPlugin = {
  kind: "executor-observer",
  observationContract: { id: "check-fixture" },
  parse(options) { return options; },
  verifiedChecks(settings) { return settings.claims ?? []; },
  create(settings) {
    const seen = [];
    return {
      observer: {
        name: settings.id,
        observeOperation({ execution, operation }) {
          for (const check of execution.plan.checks ?? []) {
            if (check.at !== operation.id) continue;
            if (settings.omit) continue;
            if (settings.reportUnauthorized || (settings.claims ?? []).includes(check.kind)) {
              const failMode = settings.failInputMode;
              const status = failMode && execution.inputMode.id === failMode ? "failed" : "passed";
              seen.push({
                checkId: settings.unknownCheckId ?? check.id,
                executionId: settings.unknownExecutionId ?? execution.executionId,
                status,
                ...(status === "failed" ? { message: "failed in " + execution.inputMode.id } : {})
              });
            }
          }
        }
      },
      output() {
        if (settings.throwOutput) throw new Error("observer output exploded");
        const base = { id: settings.id, kind: "check-fixture", measurements: [], evidence: {}, errors: [] };
        return settings.noChecksField ? base : { ...base, checks: seen };
      }
    };
  }
};
`);
  return { executorPath, observerPath };
}

test("multi-journey composition prefixes check IDs, at, and target; items without checks produce byte-identical plans", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "host-plan-checks-prefix-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { executorPath, observerPath } = await writeCheckModules(dir);
  const configPath = join(dir, "mesh.yaml");
  await writeFile(configPath, stringify({
    kind: "suite", outputDir: "results",
    model: { use: ujgModel, extensions: [{ id: "focus", use: focusExtension }] },
    modalitySelectors: { keyboard: { use: modalityPlugin, options: { preset: "keyboard-only" } } },
    executors: {
      web: {
        use: executorPath,
        observers: [{ use: observerPath, options: { id: "focus", claims: ["urn:openuji:check:focus-restore"] } }]
      }
    },
    tests: {
      composed: {
        journeys: [
          { id: "first", source: dialogFixture, select: "urn:scenario:share", checks: ["focus/restore"], executor: "web" },
          { id: "second", source: dialogFixture, select: "urn:scenario:share", checks: ["focus/restore"], executor: "web" }
        ],
        inputModes: [{ id: "kb", journeys: { first: "keyboard", second: "keyboard" } }]
      },
      unchecked: {
        journeys: [{ id: "site", source: websiteFixture, select: "urn:scenario:website", executor: "web" }],
        inputModes: [{ id: "kb", journeys: { site: "keyboard" } }]
      }
    }
  }));
  const prepared = await prepareSuite(configPath);
  const recipe = suiteRecipe(prepared);
  const composedPlan = recipe.tests.find((item) => item.id === "composed")!.compiled.plan;
  const planChecks = composedPlan.checks ?? [];
  assert.equal(planChecks.length, 2);
  for (const [index, prefix] of ["first/", "second/"].entries()) {
    const item = planChecks[index]!;
    assert.ok(item.id.startsWith(prefix));
    assert.ok(item.at.startsWith(prefix));
    assert.ok(item.target?.startsWith(prefix));
    assert.equal(composedPlan.operations.find((op) => op.id === item.at)?.kind, "state");
    assert.equal(composedPlan.operations.find((op) => op.id === item.target)?.kind, "transition");
  }
  const uncheckedPlan = recipe.tests.find((item) => item.id === "unchecked")!.compiled.plan;
  assert.equal("checks" in uncheckedPlan, false);
});

test("unclaimed or doubly claimed check kinds fail preflight before any service starts, scoped per segment executor", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "host-plan-checks-preflight-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { executorPath, observerPath } = await writeCheckModules(dir);
  const writeConfig = async (executors: Record<string, unknown>, extraChecks?: unknown) => {
    const path = join(dir, "mesh.yaml");
    await writeFile(path, stringify({
      kind: "suite", outputDir: "results",
      model: { use: ujgModel, extensions: [{ id: "focus", use: focusExtension }] },
      services: { stack: { use: serviceFixture, options: { name: "stack", log: "events.jsonl" } } },
      modalitySelectors: { keyboard: { use: modalityPlugin, options: { preset: "keyboard-only" } } },
      executors,
      tests: {
        dialog: {
          services: ["stack"],
          journeys: [{ id: "pages", source: dialogFixture, select: "urn:scenario:share", checks: extraChecks ?? ["focus/restore"], executor: "webA" }],
          inputModes: [{ id: "kb", journeys: { pages: "keyboard" } }]
        }
      }
    }));
    return path;
  };

  // 1. Unclaimed on segment's executor (even when claimed on a DIFFERENT executor webB!).
  const unclaimed = await writeConfig({
    webA: { use: executorPath, observers: [{ use: observerPath, options: { id: "idle", claims: [] } }] },
    webB: { use: executorPath, observers: [{ use: observerPath, options: { id: "other", claims: ["urn:openuji:check:focus-restore"] } }] }
  });
  await assert.rejects(validateSuite(unclaimed), /no observer on executor webA verifies plan check .*urn:openuji:check:focus-restore/);
  await assert.rejects(runSuite(unclaimed), /no observer on executor webA verifies plan check/);
  await assert.rejects(access(join(dir, "events.jsonl")), "no service may start on preflight failure");

  // 2. Doubly claimed on the same executor.
  const duplicate = await writeConfig({
    webA: {
      use: executorPath,
      observers: [
        { use: observerPath, options: { id: "focus-1", claims: ["urn:openuji:check:focus-restore"] } },
        { use: observerPath, options: { id: "focus-2", claims: ["urn:openuji:check:focus-restore"] } }
      ]
    }
  });
  await assert.rejects(validateSuite(duplicate), /multiple observers on executor webA verify plan check.*executors\.webA\.observers\[0\], executors\.webA\.observers\[1\]/);
  await assert.rejects(access(join(dir, "events.jsonl")));

  // 3. Duplicate check provider names in YAML item config fail schema validation.
  const dupYaml = await writeConfig({
    webA: { use: executorPath, observers: [{ use: observerPath, options: { id: "focus-1", claims: ["urn:openuji:check:focus-restore"] } }] }
  }, ["focus/restore", "focus/restore"]);
  await assert.rejects(validateSuite(dupYaml), /Duplicate check focus\/restore/);
});

test("host run verdicts enforce passing checks across input modes, reject unauthorized/missing results, and report preflight observer diagnostics (F7)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "host-plan-checks-run-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { executorPath, observerPath } = await writeCheckModules(dir);

  const runCase = async (name: string, observers: readonly Record<string, unknown>[], inputModes = [{ id: "kb", journeys: { pages: "keyboard" } }]) => {
    const configPath = join(dir, `${name}.yaml`);
    const outputDir = join(dir, `out-${name}`);
    await writeFile(configPath, stringify({
      kind: "suite", outputDir,
      model: { use: ujgModel, extensions: [{ id: "focus", use: focusExtension }] },
      modalitySelectors: { keyboard: { use: modalityPlugin, options: { preset: "keyboard-only" } } },
      executors: { web: { use: executorPath, observers } },
      tests: {
        dialog: {
          journeys: [{ id: "pages", source: dialogFixture, select: "urn:scenario:share", checks: ["focus/restore"], executor: "web" }],
          inputModes
        }
      }
    }));
    const run = await runSuite(configPath);
    const saved = await readRunRecord(outputDir);
    assert.equal(saved.ok, run.ok);
    return { run, saved };
  };

  // 1. Single responsible observer passes; checkObservers recorded and round-trips cleanly.
  const ok = await runCase("ok", [{ use: observerPath, options: { id: "focus-obs", claims: ["urn:openuji:check:focus-restore"] } }]);
  assert.equal(ok.run.ok, true);
  const checkId = ok.saved.tests[0]!.plan.checks![0]!.id;
  assert.deepEqual(ok.saved.tests[0]!.checkObservers, { [checkId]: "focus-obs" });

  // 2. Check passes in one input mode and fails in another -> test fails.
  const mixed = await runCase(
    "mixed-modes",
    [{ use: observerPath, options: { id: "focus-obs", claims: ["urn:openuji:check:focus-restore"], failInputMode: "kb-2" } }],
    [{ id: "kb-1", journeys: { pages: "keyboard" } }, { id: "kb-2", journeys: { pages: "keyboard" } }]
  );
  assert.equal(mixed.run.tests[0]!.result.ok, true, "execution passed");
  assert.equal(mixed.run.ok, false, "failed check in kb-2 must fail the test");

  // 3. Missing result from responsible observer blocks pass even when execution passed.
  const omitted = await runCase("omitted", [{ use: observerPath, options: { id: "focus-obs", claims: ["urn:openuji:check:focus-restore"], omit: true } }]);
  assert.equal(omitted.run.tests[0]!.result.ok, true);
  assert.equal(omitted.run.ok, false);

  // 4. Unauthorized non-responsible observer reporting a check fails the test EVEN WHEN the responsible observer passed (F3).
  const unauthorized = await runCase("unauthorized", [
    { use: observerPath, options: { id: "focus-obs", claims: ["urn:openuji:check:focus-restore"] } },
    { use: observerPath, options: { id: "rogue-obs", claims: [], reportUnauthorized: true } }
  ]);
  assert.equal(unauthorized.run.ok, false);
  assert.ok(unauthorized.run.tests[0]!.observerErrors.some((err) => /rogue-obs reported check .* not assigned to it/.test(err.message)));

  // 5. Missing responsible observer output fails with diagnostics naming the preflight-assigned observer component (F7).
  const crashed = await runCase("crashed", [{ use: observerPath, options: { id: "focus-obs", claims: ["urn:openuji:check:focus-restore"], throwOutput: true } }]);
  assert.equal(crashed.run.ok, false);
  assert.equal(crashed.saved.tests[0]!.checkObservers?.[checkId], undefined);
  assert.ok(crashed.saved.tests[0]!.observerErrors.some((err) => /executors\.web\.observers\[0\] \(focus-obs\) did not produce a valid output/.test(err.message)));
});

test("discovery mode omits checks from discovery execution without claiming verification, while still validating check providers", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "host-plan-checks-discovery-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { executorPath } = await writeCheckModules(dir);
  const configPath = join(dir, "mesh.yaml");
  await writeFile(configPath, stringify({
    kind: "suite", outputDir: "results",
    model: { use: ujgModel, extensions: [{ id: "focus", use: focusExtension }] },
    modalitySelectors: { keyboard: { use: modalityPlugin, options: { preset: "keyboard-only" } } },
    // Executor has NO observers: normal preflight fails, discovery succeeds (without checks on the discovery plan).
    executors: { web: { use: executorPath, observers: [] } },
    tests: {
      dialog: {
        journeys: [{ id: "pages", source: dialogFixture, select: "urn:scenario:share", checks: ["focus/restore"], executor: "web" }],
        inputModes: [{ id: "kb", journeys: { pages: "keyboard" } }]
      }
    }
  }));

  await assert.rejects(validateSuite(configPath), /no observer on executor web verifies plan check/);
  const prepared = await prepareSuite(configPath, { discovery: { rediscover: false, record() {} } });
  const run = await executeSuite(prepared, { outputDir: join(dir, "discover-out") });
  assert.equal(run.ok, true, JSON.stringify(run.errors));
  assert.equal("checks" in run.tests[0]!.plan, false, "discovery run must not claim unverified checks");
  assert.equal("checkObservers" in run.tests[0]!, false);

  // Unknown check provider name is still rejected in discovery mode at compile time.
  const badPath = join(dir, "bad.yaml");
  await writeFile(badPath, stringify({
    kind: "suite", outputDir: "results",
    model: { use: ujgModel, extensions: [{ id: "focus", use: focusExtension }] },
    modalitySelectors: { keyboard: { use: modalityPlugin, options: { preset: "keyboard-only" } } },
    executors: { web: { use: executorPath, observers: [] } },
    tests: {
      dialog: {
        journeys: [{ id: "pages", source: dialogFixture, select: "urn:scenario:share", checks: ["focus/nonexistent"], executor: "web" }],
        inputModes: [{ id: "kb", journeys: { pages: "keyboard" } }]
      }
    }
  }));
  await assert.rejects(prepareSuite(badPath, { discovery: { rediscover: false, record() {} } }), /Unknown check provider focus\/nonexistent/);
});

test("host constructs checkObservers with Object.fromEntries so prototype-key check IDs remain own data properties (M1)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "host-plan-checks-proto-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const outputDir = join(dir, "out-proto");
  const stateOp = {
    id: "state-after", sequence: 0, kind: "state" as const, actorId: "a", touchpointId: "web",
    entry: { id: "entry", stateId: "s" }, state: { id: "s" }, surface: { id: "surf" },
    target: { expectedMatchCount: 1, bindings: [], observation: { stateId: "s", surfaceId: "surf", expectedMatchCount: 1, bindings: [] } }
  };
  const plan = {
    id: "proto-test",
    operations: [stateOp],
    checks: [{ id: "__proto__", kind: "urn:openuji:check:focus-restore", at: "state-after" }]
  };
  const compiled = { plan, segments: new Map(), views: new Map() };
  const checkObservers = new Map([["__proto__", Object.freeze({ index: 0, label: "executors.web.observers[0]" })]]);
  const recipe = {
    outputDir,
    services: [],
    loaded: {
      path: join(dir, "mesh.yaml"),
      config: { observerTimeoutMs: 5_000, runtimeObserverTimeoutMs: 5_000, cleanupTimeoutMs: 5_000, services: {}, tests: {}, executors: {}, modalitySelectors: {}, outputDir, kind: "suite" }
    } as never,
    tests: [{
      id: "proto-test",
      compiled,
      services: [],
      timeoutMs: 5_000,
      validateInputs() {},
      async assemble() {
        return Object.freeze({
          id: "proto-test",
          plan,
          compiled,
          executor: {
            name: "stub",
            createSession() {
              return {
                async start() {},
                async openEntry() {},
                async assertState() {},
                async performTransition() {},
                async recordControlFlow() {}
              };
            }
          },
          inputModes: [{ id: "kb" }],
          observers: [{
            observer: { name: "focus-obs" },
            output: ({ result }: { result: { executions: readonly { executionId: string }[] } }) => ({
              id: "focus-obs",
              kind: "focus",
              measurements: [],
              evidence: {},
              errors: [],
              checks: result.executions.map((execution) => ({
                checkId: "__proto__",
                executionId: execution.executionId,
                status: "passed" as const
              }))
            })
          }],
          checkObservers,
          services: [],
          evidenceFiles: () => [],
          timeoutMs: 5_000
        });
      }
    }]
  };

  const run = await executeSuite(preparedSuite(recipe));
  assert.equal(run.ok, true, JSON.stringify(run.tests[0]?.observerErrors));
  const recorded = run.tests[0]!.checkObservers!;
  assert.equal(Object.hasOwn(recorded, "__proto__"), true);
  assert.equal(recorded["__proto__"], "focus-obs");
  assert.equal(Object.getPrototypeOf(recorded), Object.prototype);

  const saved = await readRunRecord(outputDir);
  assert.equal(saved.ok, true);
  assert.equal(Object.hasOwn(saved.tests[0]!.checkObservers!, "__proto__"), true);
  assert.equal(saved.tests[0]!.checkObservers!["__proto__"], "focus-obs");
  assert.equal(Object.getPrototypeOf(saved.tests[0]!.checkObservers!), Object.prototype);
});
