/**
 * The command-line contract: what `journey-mesh --help` promises, checked against what the CLI does. Third-party
 * tools parse this output, so a failure here means either the behaviour or the contract changed by accident.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { execFile, spawn } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { stringify } from "yaml";
import { materialisableProject, type Json } from "../../host/test/support/materialisable-project.js";
import { cli, suiteFixture } from "./suite-fixture.js";

const exec = promisify(execFile);
const contract = fileURLToPath(new URL("../contract/journey-mesh.help.txt", import.meta.url));
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const run = (args: readonly string[], cwd?: string) => {
  const command = exec(process.execPath, [cli, ...args], { cwd });
  command.child.stdin?.end();
  return command;
};
const fails = (args: readonly string[], code: number, stderr: RegExp) => assert.rejects(run(args), (error: unknown) => {
  const failure = error as { code: number; stderr: string };
  assert.equal(failure.code, code);
  assert.match(failure.stderr, stderr);
  return true;
});

test("--help matches contract/journey-mesh.help.txt (UPDATE_CLI_CONTRACT=1 pnpm test rewrites it)", async () => {
  const { stdout } = await run(["--help"]);
  if (process.env.UPDATE_CLI_CONTRACT) { await mkdir(dirname(contract), { recursive: true }); await writeFile(contract, stdout); }
  assert.equal(stdout, await readFile(contract, "utf8"));
});

test("exit 2: argument errors name the problem on their first line", async () => {
  await fails(["bogus"], 2, /^Unknown command "bogus"\. Run journey-mesh --help for the commands\.\n$/);
  await fails(["toString"], 2, /^Unknown command "toString"/);
  await fails(["services", "up", "mesh.yaml"], 2, /^Unknown command "services"/);
  await fails(["services", "down", "mesh.yaml"], 2, /^Unknown command "services"/);
  await fails(["manual", "mesh.yaml"], 2, /--test/);
  await fails(["test"], 2, /^Missing arguments for test\.\nUsage: journey-mesh test <config\.yaml>/);
  await fails(["test", "a.yaml", "b.yaml"], 2, /^Unexpected argument "b\.yaml" for test\./);
  await fails(["test", "a.yaml", "--tset", "x"], 2, /^Unknown option --tset for test\./);
  await fails(["test", "a.yaml", "--test"], 2, /^Missing value for --test\./);
  await fails(["discover", "a.yaml", "--profile", "x"], 2, /^Unknown option --profile for discover\./);
  await fails(["discover", "a.yaml", "--variant", "x"], 2, /^Unknown option --variant for discover\./);
  await fails(["test", join(tmpdir(), "missing-mesh.yaml")], 2, /^No such configuration file: .*missing-mesh\.yaml\n$/);
});

test("exit 2: report and export name a directory that is not a run, or has no report yet", async () => {
  const empty = await mkdtemp(join(tmpdir(), "journey-cli-empty-"));
  await fails(["report", join(empty, "missing")], 2, /^Not a run directory: .*missing \(no run\.json\)\n$/);
  await fails(["report", empty], 2, /^Not a run directory/);
  await fails(["export", empty], 2, /^Not a run or comparison directory: .* \(no report\/report\.json\)\n$/);
  const suite = await suiteFixture();
  await run(["test", suite.path, "--no-report"]);
  await fails(["export", suite.output], 2, /has no report yet\. Build it with:\n {2}journey-mesh report /);
});

test("test: default output is test-results next to the YAML; prints PASS <id>, Run record and Report model", async () => {
  const suite = await suiteFixture();
  delete (suite.config as { outputDir?: string }).outputDir; await suite.save();
  const { stdout } = await run(["test", suite.path], tmpdir());
  const output = join(suite.directory, "test-results");
  assert.match(stdout, /^PASS sharing$/m);
  assert.match(stdout, new RegExp(`^Run record: ${literal(join(output, "run.json"))}$`, "m"));
  assert.match(stdout, new RegExp(`^Report model: ${literal(join(output, "report/report.json"))}$`, "m"));
});

test("validate: takes several configurations, prints Valid tests: <config>#<id>, and runs nothing", async () => {
  const [first, second] = [await suiteFixture(), await suiteFixture()];
  const { stdout } = await run(["validate", first.path, second.path]);
  assert.equal(stdout, `Valid tests: ${first.path}#sharing, ${second.path}#sharing\n`);
  for (const suite of [first, second]) await assert.rejects(access(join(suite.directory, "events.jsonl")));
});

const lines = (text: string) => text.trimEnd().split("\n");

test("materialise: prints MATERIALISED <id>: <path> and each intended way that failed; test and validate then accept the document", async () => {
  const { config, path, configure, write } = await materialisableProject((raw) => { raw.tests.buy.inputModes.pop(); });
  await fails(["test", config, "--no-report"], 2, /^Configuration error in test "buy":\nThere is no materialisation at .*; run journey-mesh materialise --test buy\n$/);
  const broken = (raw: Json) => { raw.executors.web.options = { page: "page.txt", broken: ["first keyboard"], policy: { unused: ["No menu was found"] } }; };
  await configure(broken);
  const [materialised, ...failures] = lines((await run(["materialise", config])).stdout);
  assert.equal(materialised, `MATERIALISED buy: ${path("generated/buy.yaml")}`);
  assert.deepEqual(failures.map((line) => line.replace(/urn:\S+/, "<id>")), [
    ...["Open", "Add", "Pay"].map((name) => `  Intended way failed: ${name} (keyboard): first keyboard is broken; continued with <id>`), "  Note: No menu was found"
  ]);
  assert.equal((await run(["validate", config])).stdout, "Valid tests: buy\n");
  await assert.rejects(run(["test", config, "--no-report"]), (error: { code?: number; stdout?: string }) => error.code === 1 && /^FAIL buy$/m.test(error.stdout!));
  await configure((raw) => { broken(raw); delete raw.executors.web.options.broken; });
  assert.match((await run(["test", config, "--no-report"])).stdout, /^PASS buy$/m);

  await write("items.txt", "pear");
  for (const command of ["test", "validate"]) await fails([command, config], 2, /^Configuration error in test "buy":\nThe materialisation .* is outdated, because service shop changed; /);
});

test("--materialisation names another document, for one --test only", async () => {
  const { config, path, generated } = await materialisableProject();
  const other = path("generated/other.yaml");
  for (const command of ["materialise", "test"]) await fails([command, config, "--materialisation", other], 2, /^--materialisation needs --test\n$/);
  assert.equal((await run(["materialise", config, "--test", "buy", "--materialisation", other])).stdout, `MATERIALISED buy: ${other}\n`);
  assert.deepEqual(await generated(), ["other.yaml", "other.yaml.<digest>.json"]);
  assert.match((await run(["test", config, "--test", "buy", "--materialisation", other, "--no-report"])).stdout, /^PASS buy$/m);
  await fails(["test", config, "--test", "buy", "--no-report"], 2, /There is no materialisation at .*buy\.yaml/);
});

test("materialise: exit 1 and FAIL <id> when a test was not materialised; exit 2 when preflight refuses one", async () => {
  const { config, configure, generated } = await materialisableProject();
  await configure((raw) => { raw.executors.web.options.unknown = "Pay"; });
  await assert.rejects(run(["materialise", config]), (error: { code?: number; stdout?: string; stderr?: string }) => {
    assert.deepEqual([error.code, error.stdout, error.stderr], [1, "FAIL buy\n", "  Error: nothing is known about Pay\n"]);
    return true;
  });
  assert.deepEqual(await generated(), []);
  await configure((raw) => { raw.services.shop.use = "./silent.mjs"; });
  await fails(["materialise", config], 2, /^Configuration error in test "buy":\nThe plugin of service shop does not declare structureInputs/);
});

for (const [signal, mode] of [["SIGINT", "default"], ["SIGTERM", "selected"]] as const) {
  test(`manual holds fixtures until ${signal} and releases them without publishing or opening a session`, { timeout: 15_000 }, async (t) => {
    const suite = await suiteFixture();
    const fixture = (name: string) => fileURLToPath(new URL(`../../host/test/fixtures/${name}.mjs`, import.meta.url));
    const task = suite.config.tests.sharing as { inputModes: { id: string; journeys: { alice: string; bob: string } }[] };
    task.inputModes.push({ ...task.inputModes[0], id: "selected" });
    Object.assign(task, { timeoutMs: 350 });
    const environment = (suite.config.tests.sharing as { environment: { options: Record<string, unknown> } }).environment;
    Object.assign(environment.options, { requireBinding: true, setupDelay: 230 });
    Object.assign(environment, { inputs: { fixture: { service: "binding", output: "token" } } });
    Object.assign(suite.config, { services: { binding: { use: fixture("binding"), dependsOn: ["stack"] },
      stack: { use: fixture("service"), options: { name: "stack", log: "services.jsonl", startDelayMs: 230 } }, automation: { use: "./missing-service.mjs" } } });
    Object.assign(suite.config.executors.first, { inputs: { automation: { service: "automation", output: "endpoint" } } });
    await suite.save();
    await mkdir(suite.output);
    await writeFile(join(suite.output, "run.json"), "previous publication");
    const flags = mode === "selected" ? ["--input-mode", mode] : [];
    const child = spawn(process.execPath, [cli, "manual", suite.path, "--test", "sharing", ...flags], { stdio: ["ignore", "pipe", "pipe"] });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
    const exit = once(child, "exit");
    const lines = createInterface({ input: child.stdout });
    const printed: string[] = [];
    for await (const line of lines) {
      printed.push(line);
      if (line.startsWith("Ready ")) break;
    }
    assert.deepEqual(printed, ["Fixture available", `Ready sharing ${mode}`]);
    await delay(400);
    assert.deepEqual(await suite.events(), [{ event: "setup" }]);
    child.kill(signal);
    assert.deepEqual(await exit, [0, null]);
    assert.deepEqual(await suite.events(), [{ event: "setup" }, { event: "teardown" }]);
    assert.equal(await readFile(join(suite.output, "run.json"), "utf8"), "previous publication");
  });
}

test("manual reports invalid selection before setup and returns failure for abandoned setup or failed teardown", async () => {
  const suite = await suiteFixture();
  const args = ["manual", suite.path, "--test", "sharing"];
  await fails([...args, "--input-mode", "missing"], 2, /Unknown input mode missing/);
  await assert.rejects(access(join(suite.directory, "events.jsonl")), { code: "ENOENT" });
  const task = suite.config.tests.sharing as { timeoutMs: number; environment: { options: Record<string, unknown> } };
  task.timeoutMs = 100;
  Object.assign(task.environment.options, { setupDelay: 1000, failTeardown: true });
  await suite.save();
  await assert.rejects(run(args), (error: { code?: number; stderr?: string; stdout?: string }) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr!, /Manual setup exceeded/);
    assert.match(error.stderr!, /Fixture teardown failure/);
    assert.doesNotMatch(error.stdout!, /^Ready /m);
    return true;
  });
  assert.deepEqual(await suite.events(), [{ event: "setup" }, { event: "teardown" }]);
});

test("manual bounds an uncooperative compiler with closed stdin before fixture effects", async () => {
  const suite = await suiteFixture();
  suite.config.model.use = "./stuck-model.mjs";
  await writeFile(join(suite.directory, "stuck-model.mjs"), `export const journeyMeshPlugin = {
    kind: "model", parse() {}, create() { return { resolveOperation() {}, compile: () => new Promise(() => {}) }; }
  };`);
  Object.assign(suite.config.tests.sharing as object, { timeoutMs: 180 });
  await suite.save();
  await fails(["manual", suite.path, "--test", "sharing"], 1, /Manual preflight exceeded its 180ms timeout/);
  await assert.rejects(access(join(suite.directory, "events.jsonl")), { code: "ENOENT" });
});

test("abandoned manual setup retains transitive fixture dependencies and releases an independent service", async () => {
  const suite = await suiteFixture();
  const use = (name: string) => fileURLToPath(new URL(`../../host/test/fixtures/${name}.mjs`, import.meta.url));
  const service = (name: string) => ({ use: use("service"), options: { name, log: "services.jsonl" } });
  Object.assign(suite.config, { cleanupTimeoutMs: 80, services: {
    stack: service("stack"), token: { use: use("binding"), dependsOn: ["stack"] }, independent: service("independent")
  } });
  const task = suite.config.tests.sharing as { environment: { options: Record<string, unknown> } };
  Object.assign(task, { timeoutMs: 200, services: ["independent"] });
  Object.assign(task.environment, { inputs: { fixture: { service: "token", output: "token" } }, dependsOn: [] });
  Object.assign(task.environment.options, { requireBinding: true, uncooperativeSetupMs: 500 });
  await suite.save();
  await fails(["manual", suite.path, "--test", "sharing"], 1, /services\.stack release unconfirmed while environment setup is active/);
  const events = (await readFile(join(suite.directory, "services.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(events.filter((e) => e.event === "down").map((e) => e.name), ["independent"]);
  assert.ok((await suite.events()).some((e) => e.event === "setup done"));
});

test("manual bounds an uncooperative service resolver before starting the fixture", async () => {
  const suite = await suiteFixture();
  await writeFile(join(suite.directory, "pending-service.mjs"), `export const journeyMeshPlugin = {
    kind: "service", parse() {}, create() { return { name: "pending", resolve: () => new Promise(() => {}) }; }
  };`);
  Object.assign(suite.config, { services: { pending: { use: "./pending-service.mjs" } } });
  Object.assign(suite.config.tests.sharing as object, { timeoutMs: 200, services: ["pending"] });
  await suite.save();
  await fails(["manual", suite.path, "--test", "sharing"], 1, /Manual provisioning exceeded 200ms/);
  await assert.rejects(access(join(suite.directory, "events.jsonl")), { code: "ENOENT" });
});

test("discover: --input-mode runs only the named execution", async () => {
  const suite = await suiteFixture();
  const executor = fileURLToPath(new URL("../../host/test/fixtures/discovery-executor.mjs", import.meta.url));
  for (const component of Object.values(suite.config.executors)) component.use = executor;
  const task = suite.config.tests.sharing as { inputModes: { id: string; journeys: { alice: string; bob: string } }[] };
  task.inputModes.push({ ...task.inputModes[0], id: "selected" });
  await suite.save();
  const { stdout } = await run(["discover", suite.path, "--input-mode", "selected"]);
  assert.match(stdout, /^PASS sharing$/m);
  const record = JSON.parse(await readFile(join(suite.output, "discover/run/tests/sharing/run.json"), "utf8"));
  assert.deepEqual(record.result.executions.map((execution: { inputModeId: string }) => execution.inputModeId), ["selected"]);
});

test("report: exit 3 when the report cannot be built; without --config no interpreter runs", async () => {
  const suite = await suiteFixture();
  await run(["test", suite.path, "--no-report"]);
  const { stdout } = await run(["report", suite.output]);
  assert.match(stdout, /^Run record: .*\/run\.json$/m);
  assert.match(stdout, /^Report model: .*\/report\/report\.json$/m);
  assert.deepEqual(JSON.parse(await readFile(join(suite.output, "report/tests/sharing.json"), "utf8")).data, []);
  suite.config.report = { interpreters: [{ use: "./missing-interpreter.mjs" }] }; await suite.save();
  await fails(["report", suite.output, "--config", suite.path], 3, /^Report could not be built: /);
});

test("export: --output writes the file and prints Exported report: <path>", async () => {
  const suite = await suiteFixture();
  await run(["test", suite.path]);
  const target = join(suite.directory, "export.json");
  assert.equal((await run(["export", suite.output, "--output", target])).stdout, `Exported report: ${target}\n`);
  assert.equal(JSON.parse(await readFile(target, "utf8")).tests[0].id, "sharing");
});

test("compare: default output comparison-results; --pairings takes the documented YAML list; prints PASS per subject and Comparison", async () => {
  const [baseline, candidate] = [await suiteFixture({ label: "Baseline" }), await suiteFixture({ label: "Candidate" })];
  for (const suite of [baseline, candidate]) await run(["test", suite.path]);
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "journey-cli-compare-")));
  const pairings = join(cwd, "pairings.yaml");
  await writeFile(pairings, stringify([{ id: "same-purpose", baseline: { test: "sharing", inputMode: "default" }, candidate: { test: "sharing", inputMode: "default" } }]));
  const { stdout } = await run(["compare", baseline.output, candidate.output, "--pairings", pairings], cwd);
  assert.match(stdout, /^PASS baseline \(Baseline\)\nPASS candidate \(Candidate\)\n/);
  assert.match(stdout, new RegExp(`^Comparison: ${literal(join(cwd, "comparison-results/report/report.json"))}$`, "m"));
  const model = JSON.parse(await readFile(join(cwd, "comparison-results/report/report.json"), "utf8"));
  assert.deepEqual(model.comparison.pairings.map((pairing: { id: string }) => pairing.id), ["same-purpose"]);
});
