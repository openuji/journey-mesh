/**
 * The generic lifecycle of a Docker Compose stack that a service plugin owns: a private env file,
 * a fresh project, a persistent ownership record, `up`, the `composeLifecycle` publications, and a
 * release that only removes what this acquisition started. Application-specific work runs in two
 * hooks: `prepare` before the env file is written (e.g. build an image) and `bootstrap` after `up`
 * (e.g. install and verify the application). Any vendor's Compose-based stack can use it, and
 * `journey-observer-docker` observes it unchanged.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { contract, startedService, type ObservationPublisher, type StartedService } from "@openuji/journey-plugin";
import { createJsonRecord, lineReader, readJsonRecord, releaseOnce, removeOwnership, runOwnedProcess, withReleaseLock, writeJsonRecord } from "@openuji/journey-plugin/node";
import { composeLifecycle, composeProgress, type ComposeResource } from "./observations.js";

/** Runs a command and returns its stdout; stderr is retained in the error on failure. `onOutput` sees both as they arrive. */
export type ComposeExecutor = (command: string, args: readonly string[], options: { cwd: string; env: Record<string, string | undefined>; signal?: AbortSignal; onOutput?: (data: string) => void }) => Promise<string>;
export const executeComposeCommand: ComposeExecutor = (command, args, options) => runOwnedProcess(command, args, { ...options, stdoutOnly: true });

/**
 * A running stack as other services see it: enough to run `docker compose` against its project.
 * A stack service publishes it as an output; services that act inside the stack (installing an app,
 * importing fixtures) take it as an input. Runtime connection metadata only, never provenance.
 */
export type ComposeStack = Readonly<{ project: string; composeFiles: readonly string[]; envFile: string; services: readonly string[] }>;
export const composeStackContract = contract<ComposeStack>("@openuji/docker-compose-stack/v1");

/** `docker` arguments that address a stack's own Compose project; append the Compose command. */
export function composeCommand(stack: Pick<ComposeStack, "project" | "envFile" | "composeFiles">): string[] {
  return ["compose", "--project-name", stack.project, "--env-file", stack.envFile, ...stack.composeFiles.flatMap((file) => ["-f", file])];
}

export type ComposeStackOptions = Readonly<{
  /** Names the stack in errors, e.g. `Nextcloud` in "Nextcloud startup and cleanup failed". */
  label: string;
  project: string;
  composeFiles: readonly string[];
  /** Holds the env file; commands run here unless a hook names another directory. */
  directory: string;
  /** Written to the private env file Compose reads, quoted so `$`, `#` and spaces stay literal. */
  environment: Readonly<Record<string, string>>;
  /** The variable that names the env file for the Compose files, e.g. `NEXTCLOUD_STACK_ENV_FILE`. */
  envFileVariable: string;
  /** The Compose services, as published in `composeLifecycle` resources. */
  services: readonly string[];
  /** The persistent ownership record, so an explicit shutdown can release the stack later. */
  ownershipFile: string;
  /** Directory holding per-engine project claims; defaults to `~/.journey-mesh/claims`. */
  claimsDirectory?: string;
}>;

/** What a hook can run: any command (in the stack directory unless `cwd` is given), until `signal` aborts. */
export type ComposeTools = Readonly<{
  run(command: string, args: readonly string[], cwd?: string): Promise<string>;
  signal?: AbortSignal;
}>;
/** After `up`: also `docker compose` against this stack's own project. */
export type ComposeProjectTools = ComposeTools & Readonly<{
  compose(...args: string[]): Promise<string>;
  /**
   * Whether a service's image has finished its entrypoint `script`: PID 1 is no longer that script.
   * Images such as Nextcloud's keep configuring the application from their entrypoint after the
   * application reports itself installed, and start the web server last; configure or use the
   * service only once this is true. An image that does not run `script` counts as finished.
   */
  entrypointFinished(service: string, script: string): Promise<boolean>;
  /**
   * Waits until `pending` reports nothing left to wait for; otherwise it returns what is still missing, e.g.
   * "the application is not installed". Fails as soon as the service's container has exited, or after `timeoutMs`
   * (default `defaultReadyTimeoutMs`), also while a `pending` call hangs.
   */
  untilReady(service: string, pending: () => Promise<string | undefined>, options?: Readonly<{ timeoutMs?: number }>): Promise<void>;
}>;

export type ComposeStackHooks = Readonly<{
  /** Before the env file is written and before any container exists. Returns environment to add or override. */
  prepare?(tools: ComposeTools): Promise<Readonly<Record<string, string>> | void>;
  /** After `up` and the `allocated` publication. Its outputs and provenance become the started service's. */
  bootstrap(tools: ComposeProjectTools): Promise<Readonly<{ outputs: Readonly<Record<string, unknown>>; provenance?: unknown }>>;
}>;

/** The ownership record. Its shape is persisted between `services up` and `services down`; keep it stable. */
type ComposeOwnership = Readonly<{
  token: string;
  project: string;
  engineId?: string;
  composeFiles: readonly string[];
  envFile: string;
  directory: string;
  claim?: string;
  containers?: readonly string[];
}>;
type ComposeClaim = Readonly<{ token: string; project: string; engineId?: string; ownershipFile: string }>;

const isString = (value: unknown): value is string => typeof value === "string";
const isStrings = (value: unknown) => Array.isArray(value) && value.every(isString);
const absentOr = (value: unknown, check: (value: unknown) => boolean) => value === undefined || check(value);
const unreadable = (kind: string, path: string) =>
  new Error(`Compose ${kind} ${path} was not written by this version of journey-mesh; stop what it names, then remove it`);

async function readComposeOwnership(path: string): Promise<ComposeOwnership | undefined> {
  const record = await readJsonRecord<Partial<Record<keyof ComposeOwnership, unknown>> | null>(path);
  if (record === undefined) return undefined;
  const { token, project, envFile, directory, composeFiles, engineId, claim, containers } = record ?? {};
  const valid = [token, project, envFile, directory].every(isString) && isStrings(composeFiles)
    && absentOr(engineId, isString) && absentOr(claim, isString) && absentOr(containers, isStrings);
  if (!valid) throw unreadable("ownership record", path);
  return record as ComposeOwnership;
}

async function readComposeClaim(path: string): Promise<ComposeClaim | undefined> {
  const record = await readJsonRecord<Partial<Record<keyof ComposeClaim, unknown>> | null>(path);
  if (record === undefined) return undefined;
  const { token, project, ownershipFile, engineId } = record ?? {};
  if (![token, project, ownershipFile].every(isString) || !absentOr(engineId, isString)) throw unreadable("project claim", path);
  return record as ComposeClaim;
}

export type ComposeReleaseOptions = Readonly<{
  envFileVariable: string;
  /** Release only the acquisition with this token; another acquisition's record is left alone, and the release fails because it cannot be confirmed. */
  expectedToken?: string;
  execute?: ComposeExecutor;
  /** Runs after ownership is verified and before anything is removed, e.g. the `before-release` publication. */
  beforeRelease?: () => Promise<void>;
}>;

async function verifyReleaseTarget(
  owned: ComposeOwnership,
  env: Record<string, string | undefined>,
  args: readonly string[],
  execute: ComposeExecutor
): Promise<void> {
  if (owned.claim) {
    const currentClaim = await readComposeClaim(owned.claim);
    if (!currentClaim || currentClaim.token !== owned.token) {
      throw new Error(`Compose project ${owned.project} claim no longer belongs to this acquisition; release cannot be confirmed`);
    }
  }
  if (owned.engineId) {
    const currentEngineId = await dockerEngineId((command, commandArgs) =>
      execute(command, commandArgs, { cwd: owned.directory, env, signal: AbortSignal.timeout(30000) })
    );
    if (currentEngineId !== owned.engineId) {
      throw new Error(`Compose project ${owned.project} belongs to Docker engine ${owned.engineId}, but the active Docker engine is ${currentEngineId}`);
    }
  }
  if (owned.containers?.length) {
    const current = await execute("docker", [...args, "ps", "--all", "--quiet"], { cwd: owned.directory, env, signal: AbortSignal.timeout(30000) });
    if (current.split(/\s+/).filter(Boolean).some((id) => !owned.containers!.includes(id))) {
      throw new Error(`Compose project ${owned.project} no longer belongs to this acquisition`);
    }
  }
}

/**
 * Release the stack an ownership record describes: hold an exclusive release lock, re-verify
 * ownership, claim, Docker engine identity, and containers under the lock, then `down --volumes`,
 * then drop the ownership record, release lock, and project claim.
 */
export async function releaseComposeStack(path: string, { envFileVariable, expectedToken, execute = executeComposeCommand, beforeRelease }: ComposeReleaseOptions): Promise<void> {
  const initial = await readComposeOwnership(path);
  if (!initial) return releasedBefore(path, expectedToken);
  if (expectedToken && initial.token !== expectedToken) {
    throw new Error(`Compose project ${initial.project} is now owned by another acquisition; this acquisition's release cannot be confirmed`);
  }
  const lockPath = `${initial.claim ?? path}.release.lock`;
  await withReleaseLock(lockPath, { label: `Compose project ${initial.project}`, token: initial.token }, async (releaseLock) => {
    const owned = await readComposeOwnership(path);
    if (!owned) return releasedBefore(path, expectedToken);
    if (owned.token !== initial.token || (expectedToken && owned.token !== expectedToken)) {
      throw new Error(`Compose project ${owned.project} is now owned by another acquisition; this acquisition's release cannot be confirmed`);
    }
    const env = { ...process.env, [envFileVariable]: owned.envFile };
    const args = composeCommand(owned);
    await verifyReleaseTarget(owned, env, args, execute);
    await beforeRelease?.();
    await execute("docker", [...args, "down", "--volumes"], { cwd: owned.directory, env, signal: AbortSignal.timeout(60000) });
    await removeOwnership(path);
    await releaseLock();
    await releaseClaim(owned.claim, owned.token);
  });
}

/** No record left: nothing to release for an explicit shutdown, but an acquisition cannot confirm its own release. */
function releasedBefore(path: string, expectedToken: string | undefined): void {
  if (expectedToken) throw new Error(`Compose ownership record ${path} is gone; this acquisition's release cannot be confirmed`);
}

/** Validation that holds for any Compose stack, before anything is allocated. */
export function validateComposeConfiguration(options: Readonly<{ project: string; composeFiles: readonly string[]; services: readonly string[]; environment: Readonly<Record<string, string>> }>): void {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(options.project)) throw new Error("Invalid Compose project name");
  if (!options.composeFiles.length || !options.services.length) throw new Error("Compose files and services are required");
  for (const [key, value] of Object.entries(options.environment)) if (!/^[A-Z_][A-Z0-9_]*$/.test(key) || /[\r\n]/.test(value)) throw new Error("Invalid stack environment entry");
}

/**
 * How long `untilReady` waits. Generous, because it only bounds a hang (an exited container fails at once) and an
 * installation on a slow virtualized disk can take longer than half an hour.
 */
export const defaultReadyTimeoutMs = 60 * 60_000;
const readyPollMs = 2000;

const late = Symbol("late");
/** `work`, or `late` if it has not settled by `deadline`. Releasing the stack ends a command left running. */
async function by<T>(deadline: number, work: Promise<T>): Promise<T | typeof late> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([work, new Promise<typeof late>((accept) => { timer = setTimeout(() => accept(late), Math.max(0, deadline - Date.now())); })]); }
  finally { clearTimeout(timer); }
}

/**
 * Compose repeats a layer's line for every step of a download or extraction; its state is the line without the
 * counters. Releases differ: a progress bar with sizes (2.x), a bare size such as `Extracting 390B` (5.x), or
 * elapsed seconds.
 */
export const composeProgressState = (line: string) => line
  .replace(/\s*\[[=> ]*\].*$/, "")
  .replace(/(?:(?:\s+|\s*\/\s*)\d+(?:\.\d+)?\s*(?:[kKMGT]?i?B|s))+\s*$/, "")
  .replace(/\s+/g, " ").trim();

const reason = (error: unknown) => error instanceof Error ? error.message : String(error);

function claimPathFor(claimsDirectory: string | undefined, engineId: string, project: string): string {
  const directory = claimsDirectory ?? join(homedir(), ".journey-mesh", "claims");
  const key = createHash("sha256").update(`${engineId}\0${project}`).digest("hex").slice(0, 24);
  return join(directory, `${key}.json`);
}

async function dockerEngineId(run: ComposeTools["run"]): Promise<string> {
  const engineId = (await run("docker", ["info", "--format", "{{.ID}}"])).trim();
  if (!engineId) throw new Error("Docker engine did not report an ID");
  return engineId;
}

/** Claim the Docker resource (engine + project) before touching shared runtime files or containers. */
async function acquireClaim(claimPath: string, claim: ComposeClaim): Promise<void> {
  await createJsonRecord(claimPath, claim).catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
    const existing = await readComposeClaim(claimPath).catch(() => undefined);
    const owner = existing?.ownershipFile ? ` (ownership record: ${existing.ownershipFile})` : "";
    throw new Error(
      `Compose project ${claim.project} is already claimed by another acquisition${owner}; remove stale claim ${claimPath} if no stack is running`,
      { cause: error }
    );
  });
}

async function releaseClaim(claimPath: string | undefined, expectedToken: string): Promise<void> {
  if (!claimPath) return;
  const current = await readComposeClaim(claimPath);
  if (current?.token === expectedToken) await removeOwnership(claimPath);
}

/** Only one acquisition may own a project: the ownership record is created exclusively, never replaced. */
async function claimOwnership(stack: ComposeStackOptions, owned: ComposeOwnership): Promise<void> {
  await createJsonRecord(stack.ownershipFile, owned).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
    throw new Error(`Compose project ${stack.project} is already owned by another acquisition; release it with journey-mesh services down`, { cause: error });
  });
}

async function prepareOwnedStack(
  stack: ComposeStackOptions,
  hooks: ComposeStackHooks,
  tools: Readonly<{ run: ComposeTools["run"]; docker: (...args: string[]) => Promise<string>; env: Record<string, string | undefined>; envFile: string; signal?: AbortSignal }>,
  token: string,
  engineId: string,
  claimPath: string
): Promise<ComposeOwnership> {
  try {
    let environment: Readonly<Record<string, string>> = stack.environment;
    const prepared = await hooks.prepare?.({ run: tools.run, signal: tools.signal });
    if (prepared) { environment = { ...environment, ...prepared }; Object.assign(tools.env, prepared); }
    // Compose consumes a private dotenv file; quote values so '$', '#' and spaces remain literal.
    await writeFile(tools.envFile, Object.entries(environment).map(([key, value]) => `${key}='${value.replaceAll("'", "\\'")}'`).join("\n") + "\n", { mode: 0o600 });
    if (await tools.docker("ps", "--all", "--quiet")) throw new Error(`Compose project ${stack.project} already has containers; select a fresh managed project`);
    if (await tools.run("docker", ["volume", "ls", "--filter", `label=com.docker.compose.project=${stack.project}`, "--quiet"])) throw new Error(`Compose project ${stack.project} already has volumes; select a fresh managed project`);
    const owned: ComposeOwnership = { token, project: stack.project, engineId, composeFiles: stack.composeFiles, envFile: tools.envFile, directory: stack.directory, claim: claimPath };
    await claimOwnership(stack, owned);
    return owned;
  } catch (error) {
    try { await releaseClaim(claimPath, token); } catch (cleanup) {
      throw new AggregateError([error, cleanup], `${stack.label} startup and claim cleanup failed: ${reason(error)}; cleanup: ${reason(cleanup)}`);
    }
    throw error;
  }
}

/**
 * Start one acquisition of a Compose stack. A failure after `up` publishes `before-release` and
 * releases what this acquisition started before rethrowing; a failure before `up` drops its claim
 * and leaves nothing behind.
 */
export async function startComposeStack(
  stack: ComposeStackOptions, hooks: ComposeStackHooks,
  { observations }: Readonly<{ observations: ObservationPublisher }>,
  { execute = executeComposeCommand, signal }: Readonly<{ execute?: ComposeExecutor; signal?: AbortSignal }> = {}
): Promise<StartedService> {
  const envFile = resolve(stack.directory, "stack.env");
  const env: Record<string, string | undefined> = { ...process.env, ...stack.environment, [stack.envFileVariable]: envFile };
  const compose = composeCommand({ project: stack.project, envFile, composeFiles: stack.composeFiles });
  const run = (command: string, args: readonly string[], cwd = stack.directory) => execute(command, args, { cwd, env, signal });
  const docker = (...args: string[]) => run("docker", [...compose, ...args]);
  await mkdir(stack.directory, { recursive: true });
  const token = randomUUID();
  const engineId = await dockerEngineId(run);
  const claimPath = claimPathFor(stack.claimsDirectory, engineId, stack.project);
  await acquireClaim(claimPath, { token, project: stack.project, engineId, ownershipFile: stack.ownershipFile });
  const owned = await prepareOwnedStack(stack, hooks, { run, docker, env, envFile, signal }, token, engineId, claimPath);
  const resource: ComposeResource = { id: token, project: stack.project, composeFiles: stack.composeFiles,
    envFile, directory: stack.directory, environment: { [stack.envFileVariable]: envFile }, services: stack.services };
  const release = releaseOnce(() => releaseComposeStack(stack.ownershipFile, { envFileVariable: stack.envFileVariable, expectedToken: token, execute,
    beforeRelease: () => observations.publish(composeLifecycle, { phase: "before-release", resource }) }));
  try {
    const seen = new Set<string>();
    let delivered = Promise.resolve();
    const progress = lineReader((line) => {
      const state = composeProgressState(line);
      if (!state || seen.has(state)) return;
      seen.add(state);
      delivered = delivered.then(() => observations.publish(composeProgress, { project: stack.project, line: state }));
    });
    try { await execute("docker", [...compose, "up", "-d"], { cwd: stack.directory, env, signal, onOutput: progress.write }); }
    finally { progress.flush(); await delivered; }
    const containers = (await docker("ps", "--all", "--quiet")).split(/\s+/).filter(Boolean);
    await writeJsonRecord(stack.ownershipFile, { ...owned, containers });
    await observations.publish(composeLifecycle, { phase: "allocated", resource });
    const entrypointFinished = (service: string, script: string) =>
      docker("exec", "-T", service, "cat", "/proc/1/cmdline").then((cmdline) => !cmdline.includes(script), () => false);
    const untilReady: ComposeProjectTools["untilReady"] = async (service, pending, { timeoutMs = defaultReadyTimeoutMs } = {}) => {
      const deadline = Date.now() + timeoutMs;
      let missing = "it has not answered";
      for (;;) {
        signal?.throwIfAborted();
        const answer = await by(deadline, pending());
        signal?.throwIfAborted();
        if (answer === undefined) return;
        if (answer !== late) missing = answer;
        const exited = await by(deadline, docker("ps", "--all", "--quiet", "--status", "exited", service).catch(() => ""));
        if (exited !== late && exited.trim()) throw new Error(`${service}: its container exited before it was ready: ${missing}`);
        if (Date.now() >= deadline) throw new Error(`${service}: not ready after ${Math.round(timeoutMs / 1000)}s: ${missing}`);
        await new Promise<void>((accept) => setTimeout(accept, Math.min(readyPollMs, deadline - Date.now())));
      }
    };
    const { outputs, provenance } = await hooks.bootstrap({ run, compose: docker, entrypointFinished, untilReady, signal });
    return startedService(outputs, provenance, release);
  } catch (error) {
    // The message carries both causes: whoever records it keeps only the message, not the aggregated errors.
    try { await release(); } catch (cleanup) { throw new AggregateError([error, cleanup], `${stack.label} startup and cleanup failed: ${reason(error)}; cleanup: ${reason(cleanup)}`); }
    throw error;
  }
}
