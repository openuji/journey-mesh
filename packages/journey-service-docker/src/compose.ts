import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { contract, serviceBinding, type ObservationPublisher, type ServiceAcquisition, type ServiceBinding } from "@openuji/journey-plugin";
import { lineReader, releaseOnce, runOwnedProcess } from "@openuji/journey-plugin/node";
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
}>;

/** What a hook can run: any command (in the stack directory unless `cwd` is given), until `signal` aborts. */
export type ComposeTools = Readonly<{
  run(command: string, args: readonly string[], cwd?: string): Promise<string>;
  signal?: AbortSignal;
}>;
/** After `up`: also `docker compose` against this stack's own project. */
export type ComposeProjectTools = ComposeTools & Readonly<{
  stack: ComposeStack;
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
  bootstrap(tools: ComposeProjectTools): Promise<ServiceBinding>;
}>;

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

export async function startComposeStack(
  stack: ComposeStackOptions, hooks: ComposeStackHooks,
  { observations }: Readonly<{ observations: ObservationPublisher }>,
  { execute = executeComposeCommand, signal }: Readonly<{ execute?: ComposeExecutor; signal?: AbortSignal }> = {}
): Promise<ServiceAcquisition> {
  const project = `${stack.project}-${randomUUID()}`;
  await mkdir(stack.directory, { recursive: true });
  const directory = await mkdtemp(join(stack.directory, "compose-"));
  const envFile = join(directory, "stack.env");
  const environment = { ...stack.environment, [stack.envFileVariable]: envFile };
  const env = { ...process.env, ...environment };
  const binding: ComposeStack = { project, envFile, composeFiles: stack.composeFiles, services: stack.services };
  const compose = composeCommand(binding);
  const run = (command: string, args: readonly string[], cwd = stack.directory) => execute(command, args, { cwd, env, signal });
  const docker = (...args: string[]) => run("docker", [...compose, ...args]);
  const resource: ComposeResource = { ...binding, id: project, directory: stack.directory, environment: { [stack.envFileVariable]: envFile } };
  const engineIdentity = async (probeSignal?: AbortSignal) => {
    const id = (await execute("docker", ["info", "--format", "{{.ID}}"], { cwd: stack.directory, env, signal: probeSignal })).trim();
    if (!id) throw new Error("Cannot identify the Docker engine");
    return id;
  };
  let engine: string | undefined;
  const release = releaseOnce(async () => {
    try {
      if (engine) await observations.publish(composeLifecycle, { phase: "before-release", resource });
    } finally {
      if (engine) {
        const cleanup = AbortSignal.timeout(60_000);
        if (await engineIdentity(cleanup) !== engine) throw new Error(`Docker engine changed while project ${project} was running`);
        await execute("docker", [...compose, "down", "--volumes"], { cwd: stack.directory, env, signal: cleanup });
      }
      await rm(directory, { recursive: true, force: true });
    }
  });
  try {
    const prepared = await hooks.prepare?.({ run, signal });
    Object.assign(environment, prepared);
    Object.assign(env, prepared);
    await writeFile(envFile, Object.entries(environment).map(([key, value]) => `${key}='${value.replaceAll("'", "\\'")}'`).join("\n") + "\n", { mode: 0o600 });
    signal?.throwIfAborted();
    engine = await engineIdentity(signal);
    const seen = new Set<string>();
    let delivered = Promise.resolve();
    const progress = lineReader((line) => {
      const state = composeProgressState(line);
      if (!state || seen.has(state)) return;
      seen.add(state);
      delivered = delivered.then(() => observations.publish(composeProgress, { project, line: state }));
    });
    try { await execute("docker", [...compose, "up", "-d"], { cwd: stack.directory, env, signal, onOutput: progress.write }); }
    finally { progress.flush(); await delivered; }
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
    const { outputs, provenance, access } = await hooks.bootstrap({ stack: binding, run, compose: docker, entrypointFinished, untilReady, signal });
    return { ...serviceBinding(outputs, provenance, access), release };
  } catch (error) {
    // The message carries both causes: whoever records it keeps only the message, not the aggregated errors.
    try { await release(); } catch (cleanup) { throw new AggregateError([error, cleanup], `${stack.label} startup and cleanup failed: ${reason(error)}; cleanup: ${reason(cleanup)}`); }
    throw error;
  }
}
