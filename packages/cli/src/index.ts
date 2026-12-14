import { access, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parse } from "yaml";
import { executeSuite, JourneyConfigError, materialiseSuite, prepareSuite, withManualEnvironment, validateSuite, type MaterialisedSuite } from "@journey-mesh/host";
import { testFailures } from "@journey-mesh/run-record";
import { runDirectory } from "@journey-mesh/run-record/node";
import { buildReport, compareRuns, defaultReportConfig, exportReport, loadReportConfig, type ComparisonPairing, type ReportConfig } from "@journey-mesh/reporter";
import { consoleJourneyProgress } from "@journey-mesh/runner/console";
import { CliUsageError, help, parseCommand, usageExitCode, type CliDefinition, type ParsedCommand } from "@journey-mesh/plugin/cli";
import { discover } from "./discover.js";

/**
 * The composition root: the only place that wires execution (host → run record) to reporting
 * (run record → report model). Neither side depends on the other.
 *
 * `cli` is the command-line contract third-party tools rely on: parsing and help derive from it, and its help is
 * committed as contract/journey-mesh.help.txt.
 */
export const cli: CliDefinition = {
  program: "journey-mesh",
  commands: {
    test: {
      arguments: ["<config.yaml>"], options: { "--test": { value: "<id>" }, "--materialisation": { value: "<file>" }, "--output": { value: "<directory>" } }, switches: ["--no-report"],
      description: ["Run the tests and write a run record to --output (default: the YAML's outputDir, else test-results next to it), then build its report model below <output>/report/ from the YAML's report: section (skip with --no-report). Without --test, every test is selected, and all must pass preflight before any starts. A test with a materialisation: path performs only the document that materialise generated there, and is refused when it is missing or outdated; --materialisation names another document for the --test. Prints PASS <id> or FAIL <id> per test, then Run record: <path> and, with a report, Report model: <path>."],
      exits: { 1: "a test failed", 3: "the tests passed, but the report could not be built" }
    },
    materialise: {
      arguments: ["<config.yaml>"], options: { "--test": { value: "<id>" }, "--materialisation": { value: "<file>" } },
      description: ["Generate the document with the steps of each test that has a materialisation: path, from the executor's interaction policy and the pages of a live session. Starts the services, takes the path once per input mode and writes no run record. Without --test, every test with a path is selected, and all must pass preflight before any starts; --materialisation names another file for the --test. Replaces only a document that it generated for the same test, and leaves it as it was when the test fails. An intended way that does not work is still declared. Prints MATERIALISED <id>: <path> or FAIL <id> per test, below it Intended way failed: <transition> for each such way."],
      exits: { 1: "a test was not materialised, or a resource was not released" }
    },
    validate: {
      arguments: ["<config.yaml>..."], options: { "--test": { value: "<id>" } },
      description: ["Preflight configurations, including the generated documents they name, without starting services or running anything. Takes several, for example both sides of a comparison. Prints Valid tests: <ids>."]
    },
    discover: {
      arguments: ["<config.yaml>"], options: { "--test": { value: "<id>" }, "--input-mode": { value: "<id>" }, "--output": { value: "<directory>" } }, switches: ["--apply", "--rediscover"],
      description: ["Find the keyboard and pointer paths the model does not declare yet, and write them to materializations.json in --output (default: discover/ in the suite's output directory). Web only: a test with a journey on any other executor, such as Android, is rejected. --apply declares the found paths through the suite's model plugin, and --rediscover measures declared paths again. An authoring aid; test never discovers."],
      exits: { 1: "a test failed, a path was not found, input modes found different paths, or preflight still fails after --apply" }
    },
    report: {
      arguments: ["<run-directory>"], options: { "--config": { value: "<config.yaml>" } },
      description: ["Rebuild <run-directory>/report/ from the run record; runs nothing. --config selects the report: section to apply. Without it, no interpreters run, so observer data such as axe results is left out. Prints Run record: <path> and Report model: <path>."],
      exits: { 3: "the report could not be built" }
    },
    export: {
      arguments: ["<run-directory>"], options: { "--output": { value: "<file.json>" } }, switches: ["--data"],
      description: ["Print the report as one JSON value with test models and views inlined, or write it to --output and print Exported report: <path>. --data also inlines every interpreter output."]
    },
    compare: {
      arguments: ["<baseline-run>", "<candidate-run>"],
      options: { "--pairings": { value: "<file.yaml>" }, "--title": { value: "<text>" }, "--config": { value: "<config.yaml>" }, "--output": { value: "<directory>", default: "comparison-results" } },
      description: [
        "Copy two run directories below --output and pair their executions by test and input mode ID; runs nothing. A subject keeps its own report; --config builds a missing one. Prints PASS or FAIL per subject, then Comparison: <path>. --pairings pairs different IDs with a YAML list of:",
        "  - { id: <id>, baseline: { test: <id>, inputMode: <id> },",
        "      candidate: { test: <id>, inputMode: <id> } }"
      ],
      exits: { 1: "a subject did not pass" }
    },
    manual: {
      arguments: ["<config.yaml>"], options: { "--test": { value: "<id>", required: true }, "--input-mode": { value: "<id>" } },
      description: ["Prepare one test's services and fixtures for a manual walkthrough. Defaults to its first applicable input mode. Prints public access details and Ready <test-id> <input-mode-id>. Stays in the foreground until SIGINT or SIGTERM, then cleans up. Runs no journey steps and writes no run record."],
      exits: { 1: "startup was interrupted or setup or cleanup failed" }
    }
  },
  notes: ["View a report or comparison with the workspace renderer:", "  pnpm --filter @journey-mesh/report-renderer serve <run-directory>"],
  exits: { 0: "Success.", 1: "Any command: an unexpected error.", 2: "Invalid arguments or configuration." }
};

export const exitCodes = Object.freeze({ passed: 0, failed: 1, configuration: usageExitCode, report: 3 });

const exists = (path: string) => access(path).then(() => true, () => false);

/** The run directory an argument names: the directory itself or its run.json. */
async function recordDirectory(path: string): Promise<string> {
  const directory = await runDirectory(path).catch(() => undefined);
  if (!directory || !await exists(resolve(directory, "run.json"))) throw new CliUsageError(`Not a run directory: ${path} (no run.json)`);
  return directory;
}

/** A run or comparison directory with a built report. */
async function reportDirectory(path: string): Promise<string> {
  if (await exists(resolve(path, "report/report.json"))) return path;
  throw new CliUsageError(await exists(resolve(path, "run.json"))
    ? `${path} has no report yet. Build it with:\n  journey-mesh report ${shellArgument(path)} --config <config.yaml>`
    : `Not a run or comparison directory: ${path} (no report/report.json)`);
}

async function readPairings(path: string): Promise<readonly ComparisonPairing[]> {
  let pairings: unknown;
  try { pairings = parse(await readFile(path, "utf8")); }
  catch (error) { throw new JourneyConfigError(`Could not read pairings ${path}: ${error instanceof Error ? error.message : "invalid file"}`); }
  if (!Array.isArray(pairings)) throw new JourneyConfigError("Pairings must be a list of { id, baseline: { test, inputMode }, candidate: { test, inputMode } }");
  return pairings as ComparisonPairing[];
}

async function reportConfig(path: string | undefined): Promise<ReportConfig> {
  if (!path) return defaultReportConfig;
  if (!await exists(path)) throw new CliUsageError(`No such configuration file: ${path}`);
  try { return await loadReportConfig(path); }
  catch (error) { throw new JourneyConfigError(`Invalid report configuration in ${path}: ${error instanceof Error ? error.message : "unreadable"}`); }
}

async function printLocations(directory: string): Promise<void> {
  if (await exists(resolve(directory, "run.json"))) console.log(`Run record: ${resolve(directory, "run.json")}`);
  if (await exists(resolve(directory, "report/report.json"))) {
    console.log(`Report model: ${resolve(directory, "report/report.json")}`);
    printViewerCommand(directory);
  }
}

function printViewerCommand(directory: string): void {
  console.log(`View with the workspace renderer:\n  pnpm --filter @journey-mesh/report-renderer serve ${shellArgument(resolve(directory))}`);
}

/** Build the report of a finished run. Report problems are warnings; they never change the run's verdict. */
async function report(directory: string, config: ReportConfig): Promise<boolean> {
  try {
    const { model } = await buildReport(directory, { config });
    for (const error of model.errors) console.error(`  Report warning${error.test ? ` (${error.test})` : ""}: ${error.message}`);
    return true;
  } catch (error) {
    console.error(`Report could not be built: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** The test to select, and another document for it. One document cannot stand for several tests. */
function selectedTest(flags: ParsedCommand["options"]) {
  const { "--test": test, "--materialisation": materialisation } = flags;
  if (materialisation && !test) throw new CliUsageError("--materialisation needs --test");
  return { test, ...(materialisation ? { materialisation } : {}) };
}

/** The tests that pass preflight, with their configuration where there are several. */
async function validTests(configs: readonly string[], test: string | undefined, signal: AbortSignal): Promise<readonly string[]> {
  const valid: string[] = [];
  for (const config of configs) {
    await reportConfig(config);
    const { tests } = await validateSuite(config, { test, signal });
    valid.push(...tests.map((id) => configs.length > 1 ? `${config}#${id}` : id));
  }
  return valid;
}

function printMaterialised({ tests, errors }: MaterialisedSuite): number {
  for (const test of tests) {
    if (test.kind === "failed") {
      console.log(`FAIL ${test.id}`);
      console.error(`  ${test.error.name}: ${test.error.message}`);
      continue;
    }
    console.log(`MATERIALISED ${test.id}: ${test.path}`);
    for (const { transition, inputMode, message, continuedWith } of test.failures) console.log(`  Intended way failed: ${transition} (${inputMode}): ${message}; continued with ${continuedWith}`);
    for (const note of test.unusedOptions) console.log(`  Note: ${note}`);
  }
  for (const error of errors) console.error(`  ${error.name}: ${error.message}`);
  return tests.every(({ kind }) => kind === "materialised") && !errors.length ? exitCodes.passed : exitCodes.failed;
}

export async function main(args: string[]): Promise<number> {
  if (!args.length || args.includes("--help")) { console.log(help(cli)); return exitCodes.passed; }
  const controller = new AbortController();
  const interrupt = () => controller.abort(new Error("Journey test interrupted"));
  let parsed: ParsedCommand | undefined;
  try {
    parsed = parseCommand(cli, args);
    const { name, positionals, options: flags, switches } = parsed;
    const [path] = positionals;
    if (name === "manual") {
      process.once("SIGINT", interrupt); process.once("SIGTERM", interrupt);
      await withManualEnvironment(path, { test: flags["--test"], inputMode: flags["--input-mode"], signal: controller.signal }, async (session) => {
        for (const detail of session.access) console.log(detail);
        console.log(`Ready ${session.test} ${session.inputMode}`);
        await waitForStop(controller.signal);
      });
      return exitCodes.passed;
    }
    if (name === "report") {
      const directory = await recordDirectory(path);
      const ok = await report(directory, await reportConfig(flags["--config"]));
      await printLocations(directory);
      return ok ? exitCodes.passed : exitCodes.report;
    }
    if (name === "export") {
      const exported = JSON.stringify(await exportReport(await reportDirectory(path), { data: switches.has("--data") }));
      if (flags["--output"]) {
        await writeFile(resolve(flags["--output"]), exported);
        console.log(`Exported report: ${resolve(flags["--output"])}`);
      } else process.stdout.write(`${exported}\n`);
      return exitCodes.passed;
    }
    if (name === "compare") {
      const outputDir = resolve(flags["--output"]);
      const config = await reportConfig(flags["--config"]);
      const comparison = await compareRuns({
        baseline: positionals[0], candidate: positionals[1], outputDir, ...(flags["--title"] ? { title: flags["--title"] } : {}), config,
        ...(flags["--pairings"] ? { pairings: await readPairings(flags["--pairings"]) } : {})
      });
      for (const side of ["baseline", "candidate"] as const) {
        const subject = comparison.comparison!.subjects[side];
        console.log(`${subject.ok ? "PASS" : "FAIL"} ${side}${subject.label ? ` (${subject.label})` : ""}`);
        for (const error of subject.errors) console.error(`  ${error.message}`);
      }
      console.log(`Comparison: ${resolve(outputDir, "report/report.json")}`);
      printViewerCommand(outputDir);
      return comparison.ok ? exitCodes.passed : exitCodes.failed;
    }
    process.once("SIGINT", interrupt); process.once("SIGTERM", interrupt);
    if (name === "discover") {
      return await discover(path, { test: flags["--test"], inputMode: flags["--input-mode"], outputDir: flags["--output"], apply: switches.has("--apply"), rediscover: switches.has("--rediscover"), signal: controller.signal });
    }
    if (name === "materialise") return printMaterialised(await materialiseSuite(path, { ...selectedTest(flags), signal: controller.signal }));
    if (name === "validate") {
      console.log(`Valid tests: ${(await validTests(positionals, flags["--test"], controller.signal)).join(", ")}`);
      return exitCodes.passed;
    }
    const selected = selectedTest(flags);
    const config = await reportConfig(path);
    const options = { ...selected, outputDir: flags["--output"] ? resolve(flags["--output"]) : undefined, signal: controller.signal };
    const prepared = await prepareSuite(path, options);
    const run = await executeSuite(prepared, { ...options, progress: [
      consoleJourneyProgress(),
      { publish(event) {
        if (event.type === "execution-completed") console.log(`  ${event.result.inputModeId}: ${event.result.outcome.kind}`);
      } }
    ] });
    for (const test of run.tests) {
      console.log(`${test.ok ? "PASS" : "FAIL"} ${test.id}`);
      for (const error of testFailures(test)) console.error(`  ${error.name}: ${error.message}`);
    }
    for (const error of run.errors) console.error(`  ${error.name}: ${error.message}`);
    const reported = switches.has("--no-report") || await report(prepared.outputDir, config);
    await printLocations(prepared.outputDir);
    return !run.ok ? exitCodes.failed : reported ? exitCodes.passed : exitCodes.report;
  } catch (error) {
    if (error instanceof CliUsageError) { console.error(error.message); return exitCodes.configuration; }
    if (error instanceof JourneyConfigError) {
      console.error(error.testId ? `Configuration error in test ${JSON.stringify(error.testId)}:` : "Configuration error:");
      console.error(error.message);
      const alternative = error.testIds.find((id) => id !== error.testId);
      if (parsed && !parsed.options["--test"] && error.testId && alternative) {
        console.error("Without --test, all configured tests must pass preflight. No tests were started.");
        console.error(`To select ${JSON.stringify(alternative)} only:\n  journey-mesh ${parsed.name} ${shellArgument(parsed.positionals[0])} --test ${shellArgument(alternative)}`);
      }
      return exitCodes.configuration;
    }
    console.error(error instanceof Error ? error.message : "Journey Mesh failed");
    return exitCodes.failed;
  } finally {
    process.removeListener("SIGINT", interrupt); process.removeListener("SIGTERM", interrupt);
  }
}

function shellArgument(value: string): string {
  return /^[A-Za-z0-9_./:@-]+$/.test(value) ? value : "'" + value.split("'").join(`'"'"'`) + "'";
}

/** A signal listener alone does not keep a headless Node process running. */
async function waitForStop(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  const keepAlive = setInterval(() => {}, 60_000);
  try { await new Promise<void>((done) => signal.addEventListener("abort", () => done(), { once: true })); }
  finally { clearInterval(keepAlive); }
}
