import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { stringify } from "yaml";
import { runSuite, validateSuite, prepareSuite, loadSuiteConfig, runConfiguredServices, configuredServiceOptions } from "@openuji/journey-host";
import { fileEvidenceStore, readRunRecord } from "@openuji/journey-run-record/node";
import { suiteRecipe } from "../src/execute.js";
// @ts-expect-error test fixture module without .d.ts
import { createServiceGate } from "./fixtures/service.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}.mjs`, import.meta.url));

async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "journey-config-"));
  const config = {
    kind: "suite", outputDir: "reports", model: { use: fixture("model") },
    modalitySelectors: { basic: { use: fixture("modality-selector") } },
    executors: {
      first: { use: fixture("executor"), options: { name: "first-provider", log: "events.jsonl" }, observers: [{ use: fixture("executor-observer"), options: {} }] },
      second: { use: fixture("executor"), options: { name: "second-provider", log: "events.jsonl" }, observers: [] }
    },
    tests: {
      sharing: {
        journeys: [
          { id: "alice", source: "model.json", select: "alice", executor: "first" },
          { id: "bob", source: "model.json", select: "bob", executor: "second" }
        ],
        inputModes: [{ id: "default", journeys: { alice: "basic", bob: "basic" } }],
        environment: { use: fixture("environment"), options: { log: "events.jsonl" } }, timeoutMs: 5_000
      }
    }
  };
  const path = join(directory, "mesh.yaml");
  await writeFile(join(directory, "model.json"), JSON.stringify({ journeys: ["alice", "bob"] }));
  const save = () => writeFile(path, stringify(config));
  const events = async () => (await readFile(join(directory, "events.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { event: string; name?: string; item?: string });
  await save();
  return { config, directory, path, save, events };
}

test("independent plugins compose ordered journeys sharing a touchpoint, fixtures, and one run record", async () => {
  const suite = await setup();
  suite.config.tests.sharing.inputModes.push({ id: "another", journeys: { alice: "basic", bob: "basic" } });
  await suite.save();
  const validation = await validateSuite(suite.path);
  assert.deepEqual(validation.tests, ["sharing"]);
  await assert.rejects(access(join(suite.directory, "events.jsonl")));
  await assert.rejects(access(join(suite.directory, "reports")));
  const result = await runSuite(suite.path);
  assert.equal(result.ok, true);
  const events = await suite.events();
  assert.deepEqual(events.map((event) => event.event), ["setup", "start", "start", "entry", "state", "entry", "state", "close", "close", "teardown", "setup", "start", "start", "entry", "state", "entry", "state", "close", "close", "teardown"]);
  assert.deepEqual(events.filter((event) => event.event === "state").map((event) => [event.name, event.item]), [["first-provider", "alice"], ["second-provider", "bob"], ["first-provider", "alice"], ["second-provider", "bob"]]);
  const operations = result.tests[0].result.evidence.executions[0].operations;
  assert.equal(new Set(operations.map((operation) => operation.operationId)).size, 2);
  const plan = result.tests[0].plan.operations;
  assert.deepEqual(plan.map((operation) => operation.segment), ["alice", "bob"]);
  assert.equal(operations[0].source?.references?.journeyItemId, undefined);
  assert.equal(operations[1].source?.references?.documentId, "model.json");
  assert.equal(operations[0].source?.references?.originalOperationId, "same-operation-id");
  assert.ok(Object.isFrozen(operations[0].source?.references));
  const output = join(suite.directory, "reports");
  const saved = await readRunRecord(output);
  assert.deepEqual(saved.tests.map((test) => test.id), ["sharing"]);
  assert.deepEqual(saved.tests[0].files.map((file) => [file.href, file.format]), [["tests/sharing/files/executors/0/observers/0/fixture-evidence.txt", "fixture/evidence"]]);
  assert.equal(await readFile(join(output, "tests/sharing/files/executors/0/observers/0/fixture-evidence.txt"), "utf8"), "fixture observation");
  assert.deepEqual(JSON.parse(await readFile(join(output, "run.json"), "utf8")).tests, [{ id: "sharing", ok: true, href: "tests/sharing/run.json" }]);
  // Execution writes evidence only: no report, viewer, or presentation data.
  for (const derived of ["index.html", "report", "manifest.json"]) await assert.rejects(access(join(output, derived)));
  assert.equal(JSON.stringify(saved).includes("nodes"), false);
});

test("same named executor is shared while separate definitions remain isolated", async () => {
  const suite = await setup(); suite.config.tests.sharing.journeys[1].executor = "first"; await suite.save();
  assert.equal((await runSuite(suite.path)).ok, true);
  const events = await suite.events();
  assert.equal(events.filter((event) => event.event === "start").length, 1);
  assert.equal(events.filter((event) => event.event === "close").length, 1);
  assert.equal(events.filter((event) => event.event === "entry").length, 2);
});

test("report sections belong to the reporting layer: the host accepts them, ignores them, and records nothing", async () => {
  const suite = await setup();
  Object.assign(suite.config, { report: { excludedPhaseIds: ["urn:phase:setup"], interpreters: [{ use: "./not-loaded-by-the-host.mjs" }], anything: true } });
  Object.assign(suite.config.tests.sharing, { report: { excludedPhaseIds: [] } });
  await suite.save();
  const run = await runSuite(suite.path);
  assert.equal(run.ok, true);
  assert.equal(run.tests[0].plan.operations.length, 2);
  assert.equal("report" in run.tests[0], false);
  Object.assign(suite.config.tests.sharing, { reporters: [] });
  await suite.save();
  await assert.rejects(validateSuite(suite.path), /Unknown setting tests.sharing.reporters/);
});

test("every evidence store writes below its own prefix of the run directory", async () => {
  const suite = await setup();
  Object.assign(suite.config, { services: { bounded: { use: fixture("service"), options: { name: "bounded", log: "events.jsonl", identity: { version: "1" } } } } });
  Object.assign(suite.config.tests.sharing, { services: ["bounded"] });
  await suite.save();
  const prepared = await prepareSuite(suite.path);
  assert.equal("artifacts" in suiteRecipe(prepared), false);
  const run = await runSuite(suite.path);
  assert.deepEqual(run.files.map((file) => file.href), ["services/bounded/bounded.identity.json"]);
  assert.deepEqual(run.tests[0].files.map((file) => file.href), ["tests/sharing/files/executors/0/observers/0/fixture-evidence.txt"]);
});

test("cleanup failures retain the original failure and quarantine later tests", async () => {
  const suite = await setup();
  Object.assign(suite.config.executors.first.options, { fail: "alice", failClose: true });
  Object.assign(suite.config.tests.sharing.environment.options, { failTeardown: true });
  const second = structuredClone(suite.config.tests.sharing);
  second.journeys = [{ id: "bob", source: "model.json", select: "bob", executor: "second" }];
  second.inputModes = [{ id: "independent", journeys: { bob: "basic" } } as typeof second.inputModes[number]];
  Object.assign(suite.config.tests, { independent: second }); await suite.save();
  const result = await runSuite(suite.path);
  assert.equal(result.ok, false); assert.equal(result.tests.length, 1);
  assert.equal(result.tests[0].result.resourceDisposition.kind, "unknown");
  assert.equal(result.errors[0].name, "CleanupQuarantineError");
  assert.match(result.tests[0].result.errors.map((error) => error.message).join("\n"), /Fixture state failure.*Fixture close failure.*Fixture teardown failure/s);
  const events = await suite.events();
  assert.deepEqual(events.filter((event) => event.event === "state").map((event) => event.item), ["alice"]);
  assert.equal(events.filter((event) => event.event === "teardown").length, 1);
  await access(join(suite.directory, "reports/run.json"));
});

test("partial executor startup always closes children and tears down shared fixtures", async () => {
  const suite = await setup(); Object.assign(suite.config.executors.second.options, { failStart: true }); await suite.save();
  assert.equal((await runSuite(suite.path)).ok, false);
  const events = await suite.events();
  assert.deepEqual(events.map((event) => event.event), ["setup", "start", "start", "close", "close", "teardown"]);
  assert.deepEqual(events.filter((event) => event.event === "close").map((event) => event.name), ["second-provider", "first-provider"]);
});

test("all selected tests preflight before any fixture mutation", async () => {
  const suite = await setup();
  const broken = structuredClone(suite.config.tests.sharing); broken.journeys[1].select = "missing";
  Object.assign(suite.config.tests, { broken }); await suite.save();
  await assert.rejects(runSuite(suite.path), /Unknown fixture journey/);
  await assert.rejects(access(join(suite.directory, "events.jsonl")));
  assert.equal((await runSuite(suite.path, { test: "sharing" })).ok, true);
});

for (const scenario of ["missing executor", "missing modality selector", "missing assignment", "duplicate item", "unsupported target", "wrong plugin kind", "wrong observation contract"] as const) {
  test(`configuration rejects ${scenario} before setup`, async () => {
    const suite = await setup();
    if (scenario === "missing executor") suite.config.tests.sharing.journeys[1].executor = "missing";
    if (scenario === "missing modality selector") suite.config.tests.sharing.inputModes[0].journeys.bob = "missing";
    if (scenario === "missing assignment") delete (suite.config.tests.sharing.inputModes[0].journeys as Record<string, string>).bob;
    if (scenario === "duplicate item") suite.config.tests.sharing.journeys[1].id = "alice";
    if (scenario === "unsupported target") Object.assign(suite.config.executors.second.options, { unsupported: "bob" });
    if (scenario === "wrong plugin kind") suite.config.executors.first.use = fixture("modality-selector");
    if (scenario === "wrong observation contract") {
      suite.config.executors.first.observers[0].use = resolve(root, "packages/journey-observer-axe/src/plugin.ts");
      suite.config.executors.first.observers[0].options = { reportId: "wrong-runtime" };
    }
    await suite.save();
    await assert.rejects(runSuite(suite.path), scenario === "wrong observation contract" ? /observation contract .* is incompatible/ : { name: "JourneyConfigError" });
    await assert.rejects(access(join(suite.directory, "events.jsonl")));
  });
}

for (const [scenario, expected] of [
  ["adapters", /`adapters:` was renamed to `executors:`/],
  ["profiles", /`profiles:` was renamed to `modalitySelectors:`/],
  ["policies", /`policies:` was renamed to `modalitySelectors:`/],
  ["tests.sharing.profiles", /tests\.sharing\.`profiles:` was renamed to `inputModes:`/],
  ["adapter", /tests\.sharing\.journeys\[0\]\.`adapter:` was renamed to `executor:`/],
  ["driver", /executors\.first\.`driver:` was renamed to `client:`/]
] as const) {
  test(`a configuration that uses the renamed key ${scenario}: is rejected and names its replacement`, async () => {
    const suite = await setup();
    const config = suite.config as Record<string, any>;
    if (scenario === "adapters") { config.adapters = config.executors; delete config.executors; }
    if (scenario === "profiles") config.profiles = config.modalitySelectors;
    if (scenario === "policies") config.policies = config.modalitySelectors;
    if (scenario === "tests.sharing.profiles") config.tests.sharing.profiles = config.tests.sharing.inputModes;
    if (scenario === "adapter") { const item = config.tests.sharing.journeys[0]; item.adapter = item.executor; delete item.executor; }
    if (scenario === "driver") config.executors.first.driver = { use: fixture("modality-selector") };
    await suite.save();
    await assert.rejects(runSuite(suite.path), expected);
    await assert.rejects(access(join(suite.directory, "events.jsonl")));
  });
}

for (const [legacy, expected] of [
  [{ kind: "adapter" }, /plugin kind `adapter` was renamed to `executor`/],
  [{ kind: "driver" }, /plugin kind `driver` was renamed to `client`/],
  [{ kind: "observer" }, /plugin kind `observer` was renamed to `executor-observer`/],
  [{ kind: "profile" }, /plugin kind `profile` was renamed to `modality-selector`/],
  [{ kind: "policy" }, /plugin kind `policy` was renamed to `modality-selector`/],
  [{ kind: "executor-observer", automation: { id: "fixture" } }, /property `automation` was renamed to `observationContract`/]
] as const) {
  test(`a plugin declaring ${JSON.stringify(legacy)} is rejected and names its replacement`, async () => {
    const suite = await setup();
    const plugin = join(suite.directory, "legacy-plugin.mjs");
    await writeFile(plugin, `export const journeyMeshPlugin = { ...${JSON.stringify(legacy)}, parse() { return {}; }, create() { return {}; } };\n`);
    suite.config.executors.first.observers[0].use = plugin;
    await suite.save();
    await assert.rejects(runSuite(suite.path), expected);
    await assert.rejects(access(join(suite.directory, "events.jsonl")));
  });
}

test("relative paths and selected environment interpolation do not mutate process.env or expose values", async () => {
  const suite = await setup();
  suite.config.executors.first.options.name = "${PROVIDER}";
  suite.config.executors.second.options.name = "${UNUSED_ANDROID_SECRET}";
  suite.config.tests.sharing.journeys[1].executor = "first";
  Object.assign(suite.config, { envFiles: ["defaults.env", { path: "optional.env", optional: true }] });
  await writeFile(join(suite.directory, "defaults.env"), "PROVIDER=from-file\n"); await suite.save();
  const result = await runSuite(suite.path, { env: { PROVIDER: "from-process" } });
  assert.equal(result.ok, true);
  assert.equal((await suite.events()).find((event) => event.event === "start")?.name, "from-process");
  assert.equal(process.env.PROVIDER, undefined);
  await assert.rejects(validateSuite(suite.path, { env: { PROVIDER: "" } }), /Missing environment variable PROVIDER at executors.first.options.name/);
  await writeFile(suite.path, "kind: suite\nkind: suite\n");
  await assert.rejects(loadSuiteConfig(suite.path), /unique/);
});

test("timeouts interrupt pending operations and retain cleanup", async () => {
  const suite = await setup(); suite.config.tests.sharing.timeoutMs = 40;
  Object.assign(suite.config.executors.first.options, { delay: 100 }); await suite.save();
  const result = await runSuite(suite.path);
  assert.equal(result.ok, false); assert.match(result.tests[0].result.errors[0].message, /timeout/);
  const events = await suite.events();
  assert.equal(events.filter((event) => event.event === "close").length, 2);
  assert.equal(events.at(-1)?.event, "teardown");
  assert.ok(!events.some((event) => event.event === "state" && event.item === "bob"));
});

test("late startup resources are released after cancellation", async () => {
  const suite = await setup(); suite.config.tests.sharing.timeoutMs = 30;
  Object.assign(suite.config.executors.first.options, { startDelay: 70 }); await suite.save();
  const result = await runSuite(suite.path); assert.equal(result.ok, false);
  await new Promise((done) => setTimeout(done, 100));
  assert.ok((await suite.events()).some((event) => event.event === "late-resource-released"));
  assert.equal((await suite.events()).filter((event) => event.event === "close").length, 1);
});

test("cooperative setup cancellation still runs teardown", async () => {
  const suite = await setup(); suite.config.tests.sharing.timeoutMs = 30;
  Object.assign(suite.config.tests.sharing.environment.options, { setupDelay: 1000 }); await suite.save();
  const result = await runSuite(suite.path); assert.equal(result.ok, false);
  assert.deepEqual((await suite.events()).map((event) => event.event), ["setup", "teardown"]);
});

test("evidence store refuses traversal", async () => {
  const artifacts = fileEvidenceStore(await mkdtemp(join(tmpdir(), "journey-store-")), "tests/x/files");
  await assert.rejects(artifacts.write({ name: "../escape.json", data: "secret", contentType: "application/json" }));
});

test("numeric-looking test names preserve YAML declaration order and dot names stay inside the output root", async () => {
  const suite = await setup(); const definition = suite.config.tests.sharing;
  // JSON/JS object enumeration would reorder these names; YAML declaration order is authoritative.
  const source = stringify({ ...suite.config, tests: {} });
  const block = stringify({ sharing: definition }).replace(/^sharing:/, '"20":');
  const blocks = [block, block.replace(/^"20":/, '"3":'), block.replace(/^"20":/, '"..":')].map((item) => item.split("\n").filter(Boolean).map((line) => `  ${line}`).join("\n"));
  await writeFile(suite.path, source.replace("tests: {}", `tests:\n${blocks.join("\n")}`));
  const result = await runSuite(suite.path);
  assert.deepEqual(result.tests.map((test) => test.id), ["20", "3", ".."]);
  assert.equal(result.tests[2].files[0].href, "tests/%2E%2E/files/executors/0/observers/0/fixture-evidence.txt");
  await access(join(suite.directory, "reports", result.tests[2].files[0].href));
});

function serviceEntry(name: string, options: Record<string, unknown> = {}, dependsOn?: readonly string[]) {
  return { use: fixture("service"), options: { name, log: "service-events.jsonl", ...options }, ...(dependsOn ? { dependsOn } : {}) };
}

async function serviceEvents(directory: string) {
  return (await readFile(join(directory, "service-events.jsonl"), "utf8")).trim().split("\n").filter(Boolean)
    .map((line) => JSON.parse(line) as { event: string; name: string });
}

test("services run in dependsOn order for up, reverse for down, and a single selection includes its dependencies", async () => {
  const suite = await setup();
  const config = { ...suite.config, services: { a: serviceEntry("a"), b: serviceEntry("b", {}, ["a"]) } };
  await writeFile(suite.path, stringify(config));
  await runConfiguredServices(suite.path, "up");
  assert.deepEqual((await serviceEvents(suite.directory)).map((event) => `${event.name}:${event.event}`), ["a:up", "b:up"]);
  await runConfiguredServices(suite.path, "down");
  assert.deepEqual((await serviceEvents(suite.directory)).slice(2).map((event) => `${event.name}:${event.event}`), ["b:down", "a:down"]);
  await writeFile(join(suite.directory, "service-events.jsonl"), "");
  await runConfiguredServices(suite.path, "up", { service: "b" });
  assert.deepEqual((await serviceEvents(suite.directory)).map((event) => `${event.name}:${event.event}`), ["a:up", "b:up"]);
});

test("services up stops at the first failure; down is best-effort across every entry", async () => {
  const suite = await setup();
  await writeFile(suite.path, stringify({
    ...suite.config,
    services: { a: serviceEntry("a", { failUp: true }), b: serviceEntry("b", {}, ["a"]) }
  }));
  await assert.rejects(runConfiguredServices(suite.path, "up"), /services\.a:.*up failure/);
  assert.deepEqual((await serviceEvents(suite.directory)).map((event) => `${event.name}:${event.event}`), ["a:up", "a:down"]);
  await writeFile(join(suite.directory, "service-events.jsonl"), "");
  await writeFile(suite.path, stringify({
    ...suite.config,
    services: { a: serviceEntry("a", { failDown: true }), b: serviceEntry("b", { failDown: true }, ["a"]) }
  }));
  await runConfiguredServices(suite.path, "up");
  await writeFile(join(suite.directory, "service-events.jsonl"), "");
  await assert.rejects(runConfiguredServices(suite.path, "down"), (error: unknown) => {
    assert.match((error as Error).message, /services\.b:.*down failure/s);
    assert.match((error as Error).message, /services\.a:.*down failure/s);
    return true;
  });
  assert.deepEqual((await serviceEvents(suite.directory)).map((event) => `${event.name}:${event.event}`), ["b:down", "a:down"]);
});

const eventNames = async (directory: string) => (await serviceEvents(directory)).map((event) => `${event.name}:${event.event}`);

test("cancellation stops waiting for a service start, and a start that settles within its window is released", async (t) => {
  const suite = await setup();
  const gateId = `cancel-in-window-${Date.now()}-${Math.random()}`;
  const gate = createServiceGate(gateId);
  t.after(() => gate.dispose());
  Object.assign(suite.config, { services: { slow: serviceEntry("slow", { gateId }), later: serviceEntry("later", {}, ["slow"]) } });
  Object.assign(suite.config.tests.sharing, { services: ["later"] });
  await suite.save();
  const controller = new AbortController();
  const running = runSuite(suite.path, { signal: controller.signal });
  await gate.entered;
  controller.abort(new Error("cancelled during service startup"));
  gate.releaseStart();
  const run = await running;
  assert.equal(run.ok, false);
  assert.equal(run.tests.length, 0);
  assert.match(run.errors[0]!.message, /cancelled during service startup/);
  assert.deepEqual(await eventNames(suite.directory), ["slow:up", "slow:down"], "the later service never starts; the slow one is released once it settles");
  assert.equal((await readRunRecord(join(suite.directory, "reports"))).ok, false);
});

test("a service start that outlives its cleanup window fails the published run and is still released when it settles", async (t) => {
  const suite = await setup();
  const gateId = `cancel-outlives-window-${Date.now()}-${Math.random()}`;
  const gate = createServiceGate(gateId);
  t.after(() => gate.dispose());
  Object.assign(suite.config, { cleanupTimeoutMs: 60, services: { slow: serviceEntry("slow", { gateId }) } });
  Object.assign(suite.config.tests.sharing, { services: ["slow"] });
  await suite.save();
  const controller = new AbortController();
  const running = runSuite(suite.path, { signal: controller.signal });
  await gate.entered;
  controller.abort(new Error("cancelled during service startup"));
  const run = await running;
  assert.equal(run.ok, false);
  assert.ok(run.errors.some((error) => error.message === "services.slow exceeded its 60ms timeout"), JSON.stringify(run.errors));
  assert.equal((await readRunRecord(join(suite.directory, "reports"))).ok, false);
  assert.deepEqual(await eventNames(suite.directory), ["slow:up"]);
  gate.releaseStart();
  await gate.finishedDown;
  assert.deepEqual(await eventNames(suite.directory), ["slow:up", "slow:down"]);
});

test("cancellation before service startup begins skips starting services and records cancellation", async () => {
  const suite = await setup();
  Object.assign(suite.config, { services: { a: serviceEntry("a") } });
  Object.assign(suite.config.tests.sharing, { services: ["a"] });
  await suite.save();
  const controller = new AbortController();
  controller.abort(new Error("cancelled before startup"));
  const run = await runSuite(suite.path, { signal: controller.signal });
  assert.equal(run.ok, false);
  assert.equal(run.tests.length, 0);
  assert.ok(run.errors.some((error) => /cancelled before startup/.test(error.message)), JSON.stringify(run.errors));
  await assert.rejects(access(join(suite.directory, "service-events.jsonl")));
});

test("a hanging independent service release is bounded; unrelated earlier services are still released in reverse and the run is published", async () => {
  const suite = await setup();
  Object.assign(suite.config, { cleanupTimeoutMs: 100, services: { a: serviceEntry("a"), b: serviceEntry("b", { hangDown: true }) } });
  Object.assign(suite.config.tests.sharing, { services: ["a", "b"] });
  await suite.save();
  const run = await runSuite(suite.path);
  assert.equal(run.ok, false);
  assert.equal(run.tests.length, 1);
  assert.equal(run.tests[0]!.ok, true);
  assert.deepEqual(run.errors.map((error) => error.message), ["services.b exceeded its 100ms timeout"]);
  assert.deepEqual(await eventNames(suite.directory), ["a:up", "b:up", "b:down", "a:down"]);
  assert.equal((await readRunRecord(join(suite.directory, "reports"))).ok, false);
});

test("a dependency service is not released while a dependent service release is still active, and reconciles once it settles", async (t) => {
  const suite = await setup();
  const depGateId = `dep-hang-down-${Date.now()}-${Math.random()}`;
  const baseGateId = `base-after-dep-${Date.now()}-${Math.random()}`;
  const depGate = createServiceGate(depGateId, { holdStart: false, holdDown: true });
  const baseGate = createServiceGate(baseGateId, { holdStart: false, holdDown: false });
  t.after(() => { depGate.dispose(); baseGate.dispose(); });
  Object.assign(suite.config, {
    cleanupTimeoutMs: 60,
    services: { a: serviceEntry("a", { gateId: baseGateId }), b: serviceEntry("b", { gateId: depGateId }, ["a"]) }
  });
  Object.assign(suite.config.tests.sharing, { services: ["b"] });
  await suite.save();
  const run = await runSuite(suite.path);
  assert.equal(run.ok, false);
  assert.ok(run.errors.some((error) => error.message === "services.b exceeded its 60ms timeout"), JSON.stringify(run.errors));
  assert.ok(run.errors.some((error) => error.name === "DependentReleaseBlockedError" && /services\.a/.test(error.message)), JSON.stringify(run.errors));
  assert.deepEqual(await eventNames(suite.directory), ["a:up", "b:up", "b:down"], "dependency a must not be torn down while b's release is still active");
  depGate.releaseDown();
  await baseGate.finishedDown;
  assert.deepEqual(await eventNames(suite.directory), ["a:up", "b:up", "b:down", "a:down"]);
});

test("services down bounds a hanging stop, and stops a dependency only once its dependent's stop settles", async (t) => {
  const suite = await setup();
  const depGateId = `down-hang-${Date.now()}-${Math.random()}`;
  const baseGateId = `down-base-${Date.now()}-${Math.random()}`;
  const depGate = createServiceGate(depGateId, { holdStart: false, holdDown: true });
  const baseGate = createServiceGate(baseGateId, { holdStart: false, holdDown: false });
  t.after(() => { depGate.dispose(); baseGate.dispose(); });
  Object.assign(suite.config, {
    cleanupTimeoutMs: 60,
    services: { a: serviceEntry("a", { gateId: baseGateId }), b: serviceEntry("b", { gateId: depGateId }, ["a"]) }
  });
  await suite.save();
  await runConfiguredServices(suite.path, "up");
  await writeFile(join(suite.directory, "service-events.jsonl"), "");
  await assert.rejects(runConfiguredServices(suite.path, "down"), (error: unknown) => {
    assert.match((error as Error).message, /services\.b exceeded its 60ms timeout/);
    assert.match((error as Error).message, /DependentReleaseBlockedError: services\.a release deferred because dependent service\(s\) b are still active/);
    return true;
  });
  assert.deepEqual(await eventNames(suite.directory), ["b:down"], "dependency a must not be stopped while b's stop still runs");
  depGate.releaseDown();
  await baseGate.finishedDown;
  assert.deepEqual(await eventNames(suite.directory), ["b:down", "a:down"]);
});

test("a dependency service is not released while a cancelled dependent service is still provisioning, and reconciles after it settles", async (t) => {
  const suite = await setup();
  const depGateId = `dep-cancel-start-${Date.now()}-${Math.random()}`;
  const baseGateId = `base-after-dep-start-${Date.now()}-${Math.random()}`;
  const depGate = createServiceGate(depGateId, { holdStart: true, holdDown: false });
  const baseGate = createServiceGate(baseGateId, { holdStart: false, holdDown: false });
  t.after(() => { depGate.dispose(); baseGate.dispose(); });
  Object.assign(suite.config, {
    cleanupTimeoutMs: 60,
    services: { a: serviceEntry("a", { gateId: baseGateId }), b: serviceEntry("b", { gateId: depGateId }, ["a"]) }
  });
  Object.assign(suite.config.tests.sharing, { services: ["b"] });
  await suite.save();
  const controller = new AbortController();
  const running = runSuite(suite.path, { signal: controller.signal });
  await depGate.entered;
  controller.abort(new Error("cancelled during dependent startup"));
  const run = await running;
  assert.equal(run.ok, false);
  assert.ok(run.errors.some((error) => error.message === "services.b exceeded its 60ms timeout"), JSON.stringify(run.errors));
  assert.ok(run.errors.some((error) => error.name === "DependentReleaseBlockedError" && /services\.a/.test(error.message)), JSON.stringify(run.errors));
  assert.deepEqual(await eventNames(suite.directory), ["a:up", "b:up"], "dependency a must remain intact while dependent b is still provisioning");
  depGate.releaseStart();
  await baseGate.finishedDown;
  assert.deepEqual(await eventNames(suite.directory), ["a:up", "b:up", "b:down", "a:down"]);
});

test("configured service options resolve environment references without loading the service", async () => {
  const suite = await setup();
  await writeFile(suite.path, stringify({ ...suite.config, services: { device: { use: "unresolvable-plugin", options: { api: "${API_LEVEL}", avd: "${AVD:-default}" } } } }));
  assert.deepEqual(await configuredServiceOptions(suite.path, "device", { env: { API_LEVEL: "35" } }), { api: "35", avd: "default" });
  await assert.rejects(configuredServiceOptions(suite.path, "missing"), { message: `${suite.path} is missing services.missing.options` });
  await assert.rejects(configuredServiceOptions(suite.path, "device", { env: {} }), /Missing environment variable API_LEVEL at services\.device\.options/);
});

test("an unknown service selection is rejected", async () => {
  const suite = await setup();
  await writeFile(suite.path, stringify({ ...suite.config, services: { a: serviceEntry("a") } }));
  await assert.rejects(runConfiguredServices(suite.path, "up", { service: "missing" }), /Unknown service missing/);
});

test("managed services start dependencies once and clean up after partial startup failures", async () => {
  const suite = await setup();
  Object.assign(suite.config, { services: {
    service: { use: fixture("service"), options: { name: "service", log: "events.jsonl" } },
    automation: { use: fixture("service"), dependsOn: ["service"], options: { name: "automation", log: "events.jsonl", failUp: true } }
  } });
  Object.assign(suite.config.tests.sharing, { services: ["automation"] }); await suite.save();
  const run = await runSuite(suite.path);
  assert.equal(run.ok, false);
  assert.match(run.errors[0].message, /up failure/);
  assert.deepEqual((await suite.events()).map(({ event, name }) => [event, name]), [["up", "service"], ["up", "automation"], ["down", "automation"], ["down", "service"]]);
});

test("operation aliases are resolved by the model binding before observers are created", async () => {
  const suite = await setup();
  Object.assign(suite.config.tests.sharing.journeys[0], { operations: { arrival: "same-operation-id" } });
  suite.config.executors.first.observers[0] = { use: resolve(root, "packages/journey-observer-ux/src/plugin.ts"), options: { id: "ux", counters: [{ id: "effort", label: "Effort", from: "alice.arrival", until: "alice.arrival" }] } };
  // The UX observer's automation must match; this assertion proves validation happens before fixtures.
  await suite.save();
  await assert.rejects(validateSuite(suite.path), /incompatible/);
  suite.config.executors.first.observers = [];
  await suite.save();
  assert.deepEqual((await validateSuite(suite.path)).tests, ["sharing"]);
  Object.assign(suite.config.tests.sharing.journeys[0], { operations: { arrival: "unknown-operation" } }); await suite.save();
  await assert.rejects(validateSuite(suite.path), /Unknown fixture operation/);
  await assert.rejects(access(join(suite.directory, "events.jsonl")));
});

test("explicit shutdown reads persisted ownership without parsing missing input or environment settings", async () => {
  const suite = await setup();
  const services = { a: serviceEntry("a"), b: serviceEntry("b", {}, ["a"]) };
  await writeFile(suite.path, stringify({ ...suite.config, services }));
  await runConfiguredServices(suite.path, "up", { service: "b" });
  services.a.options.name = "${MISSING_SHUTDOWN_VALUE}";
  await writeFile(suite.path, stringify({ ...suite.config, envFiles: [{ env: "MISSING_SHUTDOWN_ENV_FILE" }], services }));
  await runConfiguredServices(suite.path, "down", { service: "b" });
  assert.deepEqual((await serviceEvents(suite.directory)).map((event) => `${event.name}:${event.event}`), ["a:up", "b:up", "b:down", "a:down"]);
});

test("explicit service management isolates diagnostics from published run outputs", async () => {
  const suite = await setup();
  const outputDir = join(suite.directory, suite.config.outputDir);
  const managedService = (version: string) => serviceEntry("managed", { identity: { version } });
  Object.assign(suite.config, { services: { managed: managedService("from-services-up") } });
  Object.assign(suite.config.tests.sharing, { services: ["managed"] });
  await suite.save();

  // services up writes diagnostics outside test-results so a subsequent suite run can still publish.
  await runConfiguredServices(suite.path, "up");
  assert.equal(
    await readFile(join(suite.directory, ".runtime/service-diagnostics/services/managed/managed.identity.json"), "utf8"),
    JSON.stringify({ version: "from-services-up" })
  );
  await assert.rejects(access(outputDir));
  await runConfiguredServices(suite.path, "down");

  Object.assign(suite.config, { services: { managed: managedService("from-suite-run") } });
  await suite.save();
  const run = await runSuite(suite.path);
  assert.equal(run.ok, true);
  const publishedEvidence = join(outputDir, "services/managed/managed.identity.json");
  const originalRunJson = await readFile(join(outputDir, "run.json"), "utf8");
  assert.equal(await readFile(publishedEvidence, "utf8"), JSON.stringify({ version: "from-suite-run" }));

  // Running services up after a suite publication never modifies published run evidence.
  Object.assign(suite.config, { services: { managed: managedService("second-services-up") } });
  await suite.save();
  await runConfiguredServices(suite.path, "up");
  try {
    assert.equal(await readFile(join(outputDir, "run.json"), "utf8"), originalRunJson);
    assert.equal(await readFile(publishedEvidence, "utf8"), JSON.stringify({ version: "from-suite-run" }));
    assert.equal(
      await readFile(join(suite.directory, ".runtime/service-diagnostics/services/managed/managed.identity.json"), "utf8"),
      JSON.stringify({ version: "second-services-up" })
    );
  } finally {
    await runConfiguredServices(suite.path, "down");
  }
});

test("ordinary functional failure with successful cleanup permits subsequent tests", async () => {
  const suite = await setup();
  Object.assign(suite.config.executors.first.options, { fail: "alice" });
  const second = structuredClone(suite.config.tests.sharing);
  second.journeys = [{ id: "bob", source: "model.json", select: "bob", executor: "second" }];
  second.inputModes = [{ id: "independent", journeys: { bob: "basic" } } as typeof second.inputModes[number]];
  Object.assign(suite.config.tests, { independent: second });
  await suite.save();
  const run = await runSuite(suite.path);
  assert.equal(run.tests.length, 2);
  assert.deepEqual(run.tests.map((test) => test.result.resourceDisposition.kind), ["released", "released"]);
  assert.equal(run.tests[1].ok, true);
  assert.deepEqual((await suite.events()).filter((event) => event.event === "state").map((event) => event.item), ["alice", "bob"]);
});

for (const phase of ["executor", "environment"] as const) {
  for (const failure of ["throw", "hang"] as const) {
    test(`${phase} cleanup ${failure} quarantines input modes and tests, then releases shared services`, async () => {
      const suite = await setup();
      Object.assign(suite.config, { cleanupTimeoutMs: 30,
        services: { shared: { use: fixture("service"), options: { name: "shared", log: "events.jsonl" } } } });
      Object.assign(suite.config.tests.sharing, { services: ["shared"] });
      const next = structuredClone(suite.config.tests.sharing);
      suite.config.tests.sharing.inputModes.push({ id: "later-input-mode", journeys: { alice: "basic", bob: "basic" } });
      Object.assign(suite.config.tests, { later: next });
      const options = phase === "executor" ? suite.config.executors.first.options : suite.config.tests.sharing.environment.options;
      const flag = phase === "executor" ? (failure === "throw" ? "failClose" : "hangClose") : (failure === "throw" ? "failTeardown" : "hangTeardown");
      Object.assign(options, { [flag]: true });
      await suite.save();
      const run = await runSuite(suite.path);
      assert.deepEqual(run.tests.map((test) => test.id), ["sharing"]);
      const result = run.tests[0].result;
      assert.equal(result.resourceDisposition.kind, "unknown");
      assert.equal(result.executions[1].outcome.kind, "failed");
      assert.equal(result.errors[1].name, "CleanupQuarantineError");
      assert.equal(run.errors[0].name, "CleanupQuarantineError");
      const events = await suite.events();
      assert.equal(events.filter((event) => event.event === "setup").length, 1);
      assert.equal(events.filter((event) => event.event === "teardown").length, 1);
      assert.equal(events.filter((event) => event.event === "close").length, 2);
      assert.equal(events.at(-1)?.event, "down");
      assert.deepEqual((await readRunRecord(join(suite.directory, "reports"))).tests[0].result.resourceDisposition, result.resourceDisposition);
    });
  }
}

test("stateful modality selectors are isolated across input mode combinations and journey assignments", async () => {
  const suite = await setup();
  const statefulSelector = join(suite.directory, "stateful-selector.mjs");
  await writeFile(statefulSelector, `
    export const journeyMeshPlugin = {
      kind: "modality-selector",
      parse() { return {}; },
      create() {
        let calls = 0;
        return {
          id: "stateful",
          appliesTo() {
            calls++;
            // Each journey item in this fixture has 1 operation; shared state across input modes or journeys would exceed 1.
            if (calls > 1) throw new Error("modality selector state leaked across assignments (calls=" + calls + ")");
            return true;
          }
        };
      }
    };
  `);
  suite.config.modalitySelectors.basic = { use: statefulSelector };
  suite.config.tests.sharing.inputModes.push({ id: "second", journeys: { alice: "basic", bob: "basic" } });
  await suite.save();
  const run = await runSuite(suite.path);
  assert.equal(run.ok, true, JSON.stringify(run.tests[0]?.result.errors));
  assert.equal(run.tests[0]?.result.executions.length, 2);
});

test("unconfirmed resource disposal fails both the test record verdict and the suite run", async () => {
  const suite = await setup();
  const unconfirmedEnv = join(suite.directory, "unconfirmed-env.mjs");
  await writeFile(unconfirmedEnv, `
    export const journeyMeshPlugin = {
      kind: "environment",
      parse() { return {}; },
      create() {
        return {
          setup(_context, resources) {
            resources.unconfirmed({ name: "UnconfirmedDisposal", message: "Remote fixture disposal is unknown" });
          }
        };
      }
    };
  `);
  Object.assign(suite.config.tests.sharing, { environment: { use: unconfirmedEnv, options: {} } });
  await suite.save();
  const run = await runSuite(suite.path);
  assert.equal(run.ok, false);
  assert.equal(run.tests[0]?.ok, false);
  assert.equal(run.tests[0]?.result.ok, false);
  assert.equal(run.tests[0]?.result.resourceDisposition.kind, "unknown");
  assert.equal(run.tests[0]?.result.executions[0]?.outcome.kind, "passed");
  const saved = await readRunRecord(join(suite.directory, "reports"));
  assert.equal(saved.tests[0]?.ok, false);
});
