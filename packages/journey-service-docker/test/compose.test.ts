import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ObservationPublisher } from "@openuji/journey-plugin";
import { composeProgressState, releaseComposeStack, startComposeStack, validateComposeConfiguration, type ComposeExecutor, type ComposeProjectTools, type ComposeStackOptions } from "../src/compose.js";
import { composeLifecycle, composeProgress, type ComposeLifecycleObservation, type ComposeProgressObservation } from "../src/observations.js";

/** A vendor-neutral stack: what a second vendor (say, Moodle) would hand to the lifecycle. */
async function fixture(respond: (args: readonly string[]) => string | undefined = () => undefined) {
  const directory = await mkdtemp(join(tmpdir(), "compose-stack-"));
  const claimsDirectory = join(directory, "claims");
  const stack: ComposeStackOptions = { label: "Moodle", project: "moodle-stack", composeFiles: ["/compose.yaml"], directory, environment: { ADMIN_PASSWORD: "it's $ecret #1" },
    envFileVariable: "MOODLE_STACK_ENV_FILE", services: ["moodle"], ownershipFile: join(directory, "ownership.json"), claimsDirectory };
  const calls: string[][] = [];
  const phases: string[] = [];
  let up = false;
  const execute: ComposeExecutor = async (command, args) => {
    calls.push([command, ...args]);
    const answer = respond(args);
    if (answer !== undefined) return answer;
    if (args[0] === "info") return "engine-test-id";
    if (args.includes("up")) up = true;
    if (args.includes("down")) up = false;
    return args.includes("ps") && up ? "container-1" : "";
  };
  const observations: ObservationPublisher = { async publish(topic, value) {
    assert.equal(topic.id, composeLifecycle.id);
    phases.push((value as ComposeLifecycleObservation).phase);
  } };
  return { stack, calls, phases, execute, observations };
}

test("a stack prepares, writes its private env file, starts, bootstraps and releases only what it started", async () => {
  const { stack, calls, phases, execute, observations } = await fixture();
  const order: string[] = [];
  const lease = await startComposeStack(stack, {
    async prepare({ run }) { order.push("prepare"); await run("docker", ["build", "-t", "moodle:local", "."]); return { MOODLE_IMAGE: "moodle:local" }; },
    async bootstrap({ compose }) { order.push(`bootstrap after ${phases.join(",")}`); await compose("exec", "-T", "moodle", "php", "admin/cli/install.php"); return { outputs: { site: "ready" }, provenance: { image: "moodle:local" } }; }
  }, { observations }, { execute });
  assert.deepEqual(order, ["prepare", "bootstrap after allocated"]);
  assert.deepEqual(lease.outputs, { site: "ready" });
  assert.equal(await readFile(join(stack.directory, "stack.env"), "utf8"), "ADMIN_PASSWORD='it\\'s $ecret #1'\nMOODLE_IMAGE='moodle:local'\n");
  assert.deepEqual(JSON.parse(await readFile(stack.ownershipFile, "utf8")).containers, ["container-1"]);
  await lease.release();
  assert.deepEqual(phases, ["allocated", "before-release"]);
  assert.ok(calls.at(-1)!.includes("down") && calls.at(-1)!.includes("--volumes"));
  await assert.rejects(readFile(stack.ownershipFile, "utf8"), { code: "ENOENT" });
});

test("an existing project is refused before anything is started, owned or removed", async () => {
  const { stack, calls, phases, execute, observations } = await fixture((args) => args.includes("ps") ? "foreign-container" : undefined);
  await assert.rejects(startComposeStack(stack, { bootstrap: async () => ({ outputs: {} }) }, { observations }, { execute }), /moodle-stack already has containers/);
  assert.ok(!calls.some((call) => call.includes("up") || call.includes("down")));
  assert.deepEqual(phases, []);
});

test("a failed bootstrap is compensated, and a failed compensation names the stack", async () => {
  const failed = await fixture();
  await assert.rejects(startComposeStack(failed.stack, { bootstrap: async () => { throw new Error("install failed"); } }, failed, { execute: failed.execute }), /install failed/);
  assert.deepEqual(failed.phases, ["allocated", "before-release"]);
  assert.ok(failed.calls.some((call) => call.includes("down")));
  const both = await fixture((args) => args.includes("down") ? (() => { throw new Error("down failed"); })() : undefined);
  await assert.rejects(startComposeStack(both.stack, { bootstrap: async () => { throw new Error("install failed"); } }, both, { execute: both.execute }),
    (error: unknown) => error instanceof AggregateError && error.message === "Moodle startup and cleanup failed: install failed; cleanup: down failed");
});

test("an explicit release leaves a project alone once it no longer holds only this acquisition's containers", async () => {
  const { stack, execute, observations } = await fixture();
  await startComposeStack(stack, { bootstrap: async () => ({ outputs: {} }) }, { observations }, { execute });
  const replaced: ComposeExecutor = async (command, args, context) => args.includes("ps") ? "container-1\nsomeone-else" : execute(command, args, context);
  await assert.rejects(releaseComposeStack(stack.ownershipFile, { envFileVariable: stack.envFileVariable, execute: replaced }), /no longer belongs to this acquisition/);
  await releaseComposeStack(stack.ownershipFile, { envFileVariable: stack.envFileVariable, execute });
  await assert.rejects(readFile(stack.ownershipFile, "utf8"), { code: "ENOENT" });
});

test("of two acquisitions of one project that race to claim it, exactly one owns and starts it", async () => {
  const { stack, calls, execute, observations } = await fixture();
  let seenInfo = 0;
  let bothReady!: () => void;
  const barrier = new Promise<void>((done) => { bothReady = done; });
  const racing: ComposeExecutor = async (command, args, context) => {
    if (args[0] === "info") {
      if (++seenInfo === 2) bothReady();
      await barrier;
      return "engine-test-id";
    }
    return execute(command, args, context);
  };
  const start = () => startComposeStack(stack, { bootstrap: async () => ({ outputs: {} }) }, { observations }, { execute: racing });
  const outcomes = await Promise.allSettled([start(), start()]);
  assert.deepEqual(outcomes.map((outcome) => outcome.status).sort(), ["fulfilled", "rejected"]);
  const rejected = outcomes.find((outcome) => outcome.status === "rejected") as PromiseRejectedResult;
  assert.match(rejected.reason.message, /^Compose project moodle-stack is already claimed by another acquisition/);
  assert.match(rejected.reason.message, new RegExp(stack.claimsDirectory!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(calls.filter((call) => call.includes("up")).length, 1);
  assert.ok(!calls.some((call) => call.includes("down")));
});

test("a losing Docker acquisition rejects at the claim and cannot overwrite stack.env", async () => {
  const { stack, execute, observations } = await fixture();
  let inPrepare!: () => void;
  const enteredPrepare = new Promise<void>((done) => { inPrepare = done; });
  let releasePrepare!: () => void;
  const prepareGate = new Promise<void>((done) => { releasePrepare = done; });

  const winner = startComposeStack(
    { ...stack, environment: { WINNER: "yes" } },
    {
      async prepare() {
        inPrepare();
        await prepareGate;
        return { PREPARED: "winner" };
      },
      bootstrap: async () => ({ outputs: {} })
    },
    { observations },
    { execute }
  );
  await enteredPrepare;

  let loserPrepared = false;
  await assert.rejects(
    startComposeStack(
      { ...stack, environment: { WINNER: "overwritten-by-loser" } },
      {
        async prepare() { loserPrepared = true; },
        bootstrap: async () => ({ outputs: {} })
      },
      { observations },
      { execute }
    ),
    (error: unknown) => error instanceof Error
      && /Compose project moodle-stack is already claimed/.test(error.message)
      && error.message.includes(stack.ownershipFile)
      && error.message.includes(stack.claimsDirectory!)
  );
  assert.equal(loserPrepared, false);

  releasePrepare();
  const lease = await winner;
  assert.equal(await readFile(join(stack.directory, "stack.env"), "utf8"), "WINNER='yes'\nPREPARED='winner'\n");
  await lease.release();
});

test("two configs with different ownership files cannot both own one Compose project on the same engine", async () => {
  const { stack, calls, execute, observations } = await fixture();
  const otherDir = await mkdtemp(join(tmpdir(), "compose-other-config-"));
  const secondStack: ComposeStackOptions = {
    ...stack,
    directory: otherDir,
    ownershipFile: join(otherDir, "other-ownership.json")
  };
  let seenInfo = 0;
  let bothReady!: () => void;
  const barrier = new Promise<void>((done) => { bothReady = done; });
  const racing: ComposeExecutor = async (command, args, context) => {
    if (args[0] === "info") {
      if (++seenInfo === 2) bothReady();
      await barrier;
      return "shared-engine-id";
    }
    return execute(command, args, context);
  };

  const outcomes = await Promise.allSettled([
    startComposeStack(stack, { bootstrap: async () => ({ outputs: {} }) }, { observations }, { execute: racing }),
    startComposeStack(secondStack, { bootstrap: async () => ({ outputs: {} }) }, { observations }, { execute: racing })
  ]);
  assert.deepEqual(outcomes.map((outcome) => outcome.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(calls.filter((call) => call.includes("up")).length, 1);
  assert.ok(!calls.some((call) => call.includes("down")));

  const winner = (outcomes.find((outcome) => outcome.status === "fulfilled") as PromiseFulfilledResult<Awaited<ReturnType<typeof startComposeStack>>>).value;
  await winner.release();
});

test("a release whose ownership record now names another acquisition fails and removes nothing", async () => {
  const { stack, calls, execute, observations } = await fixture();
  const lease = await startComposeStack(stack, { bootstrap: async () => ({ outputs: {} }) }, { observations }, { execute });
  const replaced = { ...JSON.parse(await readFile(stack.ownershipFile, "utf8")), token: "another-acquisition" };
  await writeFile(stack.ownershipFile, JSON.stringify(replaced));
  await assert.rejects(lease.release(), /moodle-stack is now owned by another acquisition; this acquisition's release cannot be confirmed/);
  assert.ok(!calls.some((call) => call.includes("down")));
  assert.deepEqual(JSON.parse(await readFile(stack.ownershipFile, "utf8")), replaced);
});

test("an acquisition whose ownership record is gone cannot confirm its release, while an explicit shutdown finds nothing to do", async () => {
  const { stack, calls, execute, observations } = await fixture();
  const lease = await startComposeStack(stack, { bootstrap: async () => ({ outputs: {} }) }, { observations }, { execute });
  await rm(stack.ownershipFile);
  await assert.rejects(lease.release(), /Compose ownership record .* is gone; this acquisition's release cannot be confirmed/);
  await releaseComposeStack(stack.ownershipFile, { envFileVariable: stack.envFileVariable, execute });
  assert.ok(!calls.some((call) => call.includes("down")));
});

test("concurrent releases cannot both destroy a project, and a reacquisition cannot race an in-flight release", async () => {
  const { stack, calls, execute, observations } = await fixture();
  let enteredDown!: () => void;
  let resumeDown!: () => void;
  const downEntered = new Promise<void>((done) => { enteredDown = done; });
  const downGate = new Promise<void>((done) => { resumeDown = done; });
  const gatedExecute: ComposeExecutor = async (command, args, context) => {
    if (args.includes("down")) {
      enteredDown();
      await downGate;
    }
    return execute(command, args, context);
  };
  const lease = await startComposeStack(stack, { bootstrap: async () => ({ outputs: {} }) }, { observations }, { execute: gatedExecute });

  const firstRelease = lease.release();
  await downEntered;

  // A second concurrent release rejects immediately at the release lock.
  await assert.rejects(
    releaseComposeStack(stack.ownershipFile, { envFileVariable: stack.envFileVariable, execute }),
    /moodle-stack release is already in progress/
  );
  // A new acquisition cannot start while the first release is still running `down`.
  await assert.rejects(
    startComposeStack(stack, { bootstrap: async () => ({ outputs: {} }) }, { observations }, { execute }),
    /moodle-stack is already claimed/
  );

  resumeDown();
  await firstRelease;
  assert.equal(calls.filter((call) => call.includes("down")).length, 1);

  // Reacquisition after the first release completes succeeds cleanly, and the old acquisition's release, already confirmed, cannot touch it.
  const secondLease = await startComposeStack(stack, { bootstrap: async () => ({ outputs: {} }) }, { observations }, { execute });
  const secondRecord = JSON.parse(await readFile(stack.ownershipFile, "utf8")) as { token: string; claim: string };
  await lease.release();
  assert.equal(calls.filter((call) => call.includes("down")).length, 1);
  assert.equal((JSON.parse(await readFile(stack.ownershipFile, "utf8")) as { token: string }).token, secondRecord.token);
  await secondLease.release();
  assert.equal(calls.filter((call) => call.includes("down")).length, 2);
});

test("release rejects when the active Docker engine changed between up and down", async () => {
  let activeEngine = "engine-alpha";
  const { stack, calls, execute, observations } = await fixture((args) => args[0] === "info" ? activeEngine : undefined);
  const lease = await startComposeStack(stack, { bootstrap: async () => ({ outputs: {} }) }, { observations }, { execute });
  const saved = JSON.parse(await readFile(stack.ownershipFile, "utf8")) as { engineId: string; claim: string };
  assert.equal(saved.engineId, "engine-alpha");

  activeEngine = "engine-beta";
  await assert.rejects(
    releaseComposeStack(stack.ownershipFile, { envFileVariable: stack.envFileVariable, execute }),
    /belongs to Docker engine engine-alpha, but the active Docker engine is engine-beta/
  );
  await assert.rejects(
    lease.release(),
    /belongs to Docker engine engine-alpha, but the active Docker engine is engine-beta/
  );
  assert.ok(!calls.some((call) => call.includes("down")));
  assert.equal((JSON.parse(await readFile(stack.ownershipFile, "utf8")) as { engineId: string }).engineId, "engine-alpha");
  assert.equal((JSON.parse(await readFile(saved.claim, "utf8")) as { engineId: string }).engineId, "engine-alpha");

  // Switching back to the owning engine allows release to succeed.
  activeEngine = "engine-alpha";
  await lease.release();
  assert.equal(calls.filter((call) => call.includes("down")).length, 1);
});

test("startup output is published once per state a layer or container reaches, before the allocation", async () => {
  const { stack, execute } = await fixture();
  const published: string[] = [];
  const observations: ObservationPublisher = { async publish(topic, value) {
    published.push(topic.id === composeProgress.id ? (value as ComposeProgressObservation).line : (value as ComposeLifecycleObservation).phase);
  } };
  /** As `docker compose up -d` prints it without a terminal. */
  const output = [" 821d9dafb26d Pulling fs layer \n", " 821d9dafb26d Downloading [=====>      ]  1.049MB/1.896MB\n 821d9dafb26d Downloading [=========>  ]  1.5",
    "MB/1.896MB\n 821d9dafb26d Download complete \n 821d9dafb26d Extracting 1 s\n 821d9dafb26d Extracting 2 s\n 821d9dafb26d Pull complete \n Container moodle-1  Started"];
  const verbose: ComposeExecutor = async (command, args, options) => {
    if (args.includes("up")) for (const chunk of output) options.onOutput?.(chunk);
    return execute(command, args, options);
  };
  await startComposeStack(stack, { bootstrap: async () => ({ outputs: {} }) }, { observations }, { execute: verbose });
  assert.deepEqual(published, ["821d9dafb26d Pulling fs layer", "821d9dafb26d Downloading", "821d9dafb26d Download complete",
    "821d9dafb26d Extracting", "821d9dafb26d Pull complete", "Container moodle-1 Started", "allocated"]);
  assert.equal(composeProgressState(" abc Extracting [==>   ]  2MB/9MB"), "abc Extracting");
});

test("a progress state drops the counters of every Compose release", () => {
  /** As Compose 5.5.0 printed them on a hosted runner. */
  const states = [
    [" 6cfa3c1603d5 Pulling fs layer 0B", "6cfa3c1603d5 Pulling fs layer"],
    [" 7a36a4ed4172 Downloading 171B", "7a36a4ed4172 Downloading"],
    [" 2bf13d043bf5 Downloading 1.049MB", "2bf13d043bf5 Downloading"],
    [" 59b353deb50e Downloading 901.1kB", "59b353deb50e Downloading"],
    [" 6cfa3c1603d5 Extracting 390B", "6cfa3c1603d5 Extracting"],
    [" 6cfa3c1603d5 Download complete 0B", "6cfa3c1603d5 Download complete"],
    [" 6cfa3c1603d5 Downloading 1.049MB / 1.896MB", "6cfa3c1603d5 Downloading"],
    [" Image postgres:16-alpine Pulled ", "Image postgres:16-alpine Pulled"],
    [" Container moodle-stack-app-1  Started", "Container moodle-stack-app-1 Started"]
  ] as const;
  for (const [line, state] of states) assert.equal(composeProgressState(line), state);
});

/** Runs `bootstrap` against a started stack whose `ps --status exited` answers `exited`. */
async function waiting(bootstrap: (tools: ComposeProjectTools) => Promise<void>, exited = "", signal?: AbortSignal) {
  const { stack, calls, execute, observations } = await fixture((args) => args.includes("--status") ? exited : undefined);
  const started = startComposeStack(stack, { bootstrap: async (tools) => { await bootstrap(tools); return { outputs: {} }; } }, { observations }, { execute, signal });
  return { started, calls };
}

test("waiting for a service ends as soon as nothing is pending", async () => {
  let polls = 0;
  const { started } = await waiting(({ untilReady }) => untilReady("moodle", async () => ++polls < 2 ? "not installed" : undefined));
  await started;
  assert.equal(polls, 2);
});

test("waiting fails at once when the service's container has exited, and releases the stack", async () => {
  const { started, calls } = await waiting(({ untilReady }) => untilReady("moodle", async () => "the application is not installed"), "container-1");
  await assert.rejects(started, /moodle: its container exited before it was ready: the application is not installed/);
  assert.deepEqual(calls.find((call) => call.includes("--status"))!.slice(-6), ["ps", "--all", "--quiet", "--status", "exited", "moodle"]);
  assert.ok(calls.some((call) => call.includes("down")));
});

test("waiting is limited by time, also while a check hangs", async () => {
  const slow = await waiting(({ untilReady }) => untilReady("moodle", async () => "the application is not installed", { timeoutMs: 20 }));
  await assert.rejects(slow.started, /moodle: not ready after 0s: the application is not installed/);
  const hung = await waiting(({ untilReady }) => untilReady("moodle", () => new Promise<string>(() => {}), { timeoutMs: 20 }));
  await assert.rejects(hung.started, /moodle: not ready after 0s: it has not answered/);
});

test("cancellation ends the wait with its reason", async () => {
  const controller = new AbortController();
  const { started } = await waiting(({ untilReady }) => untilReady("moodle", async () => { controller.abort(new Error("cancelled")); return "pending"; }), "", controller.signal);
  await assert.rejects(started, /cancelled/);
});

test("configuration that holds for any stack is validated before allocation", () => {
  const valid = { project: "moodle-stack", composeFiles: ["/compose.yaml"], services: ["moodle"], environment: { KEY: "value" } };
  validateComposeConfiguration(valid);
  assert.throws(() => validateComposeConfiguration({ ...valid, project: "Moodle Stack" }), /Invalid Compose project name/);
  assert.throws(() => validateComposeConfiguration({ ...valid, services: [] }), /Compose files and services are required/);
  assert.throws(() => validateComposeConfiguration({ ...valid, environment: { key: "value" } }), /Invalid stack environment entry/);
});
