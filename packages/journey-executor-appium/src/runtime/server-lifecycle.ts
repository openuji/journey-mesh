import { runOwnedProcess, spawnOwnedProcess } from "@openuji/journey-plugin/node";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { defaultAppiumHome, ensureAutomationDriver, resolveAppiumEntry, type AutomationDriver } from "./appium-server.js";
import { defaultCapture, type Capture, type Foreground } from "./process.js";

export type AppiumState = { pid: number; port: number; url: string; logPath: string; appiumHome: string };
export type BackgroundHandle = { pid: number };
export type Background = (
  command: string,
  args: readonly string[],
  options: { env: NodeJS.ProcessEnv; cwd: string; logPath: string }
) => Promise<BackgroundHandle>;

export type AppiumUpOptions = {
  root?: string;
  statePath?: string;
  abortSignal?: AbortSignal;
  environment?: NodeJS.ProcessEnv;
  port?: number;
  capture?: Capture;
  foreground?: Foreground;
  background?: Background;
  ready?: (url: string) => Promise<boolean>;
  alive?: (pid: number) => boolean;
  isPortAvailable?: (port: number) => Promise<boolean>;
  signal?: (pid: number, name: NodeJS.Signals) => void;
  pause?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
  /** Device UDIDs that must be up; the service passes its devices input or its recorded device. */
  devices?: readonly string[];
};

export type AppiumDownOptions = {
  root?: string;
  statePath?: string;
  state?: AppiumState;
  capture?: Capture;
  alive?: (pid: number) => boolean;
  signal?: (pid: number, name: NodeJS.Signals) => void;
  pause?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
};

/** One platform's local Appium server: where it records itself, its devices, and the driver it installs. */
export type AppiumRuntime = Readonly<{
  /** Names the server in errors, e.g. `Appium iOS`. */
  label: string;
  /** Tags its log lines, e.g. `appium:ios` in `[appium:ios:up]`. */
  logTag: string;
  /** Names its state file under `.runtime/`, its log directory under `.tmp/` and its log files. */
  name: string;
  defaultPort: number;
  noDevicesMessage: string;
  /** How to recover from a recorded server that runs but does not answer. */
  notReadyHint: string;
  driver: AutomationDriver;
  /** The server's environment; Android adds its SDK. */
  environment(environment: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv>;
  /** Refuses devices that are not up. */
  checkDevices(devices: readonly string[], capture: Capture, env: NodeJS.ProcessEnv): Promise<void>;
}>;

export async function portAvailable(port: number): Promise<boolean> {
  const server = createServer();
  return new Promise((done) => {
    server.once("error", () => done(false));
    server.listen(port, "127.0.0.1", () => server.close(() => done(true)));
  });
}

export async function appiumReady(url: string): Promise<boolean> {
  try {
    const response = await fetch(new URL("status", url), { signal: AbortSignal.timeout(5_000) });
    if (!response.ok) return false;
    const body = await response.json() as { value?: { ready?: boolean } };
    return body?.value?.ready !== false;
  } catch { return false; }
}

export function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch { return false; }
}

const killGroup = (pid: number, name: NodeJS.Signals) => process.kill(-pid, name);

/** Captures a child's standard output only, so diagnostics it writes to stderr never reach a parser. */
export function ownedCapture(env: NodeJS.ProcessEnv, root: string, abortSignal?: AbortSignal): Capture {
  return async (command, args, options = {}) => {
    try { return { stdout: await runOwnedProcess(command, args, { env, cwd: root, signal: abortSignal, stdoutOnly: true, timeoutMs: options.timeout ?? 30_000 }), stderr: "" }; }
    catch (error) {
      if (options.optional && !abortSignal?.aborted) return { stdout: "", stderr: String(error), failed: true };
      throw error;
    }
  };
}

/** Every capture checks for cancellation before and after the command. */
function cancellable(capture: Capture, abortSignal?: AbortSignal): Capture {
  return async (...args) => {
    abortSignal?.throwIfAborted();
    const result = await capture(...args);
    abortSignal?.throwIfAborted();
    return result;
  };
}

/** Starts or reuses the platform's local Appium server; the devices must already be up. */
export async function appiumServerUp(runtime: AppiumRuntime, options: AppiumUpOptions = {}): Promise<AppiumState & { owned: boolean }> {
  const { root = process.cwd(), port = runtime.defaultPort, devices, log = console.log } = options;
  options.abortSignal?.throwIfAborted();
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Appium port must be an integer from 1 through 65535");
  const statePath = options.statePath ?? resolve(root, ".runtime", `${runtime.name}.json`);
  if (!devices?.length) throw new Error(runtime.noDevicesMessage);
  const { env, appiumHome, capture, foreground } = await serverHost(runtime, root, options);
  await runtime.checkDevices(devices, capture, env);
  const reused = await reuseRecorded(runtime, statePath, port, options);
  if (reused) return reused;
  await rm(statePath, { force: true });
  if (!await (options.isPortAvailable ?? portAvailable)(port)) throw new Error(`Port ${port} is already in use; stop that service or pass --port <port>`);
  await ensureAutomationDriver(runtime.driver, { appiumHome, capture, foreground });
  const state = await startServer(runtime, { root, port, env, appiumHome }, options.background);
  try {
    await awaitReady(runtime, state, statePath, options);
    return { ...state, owned: true };
  } catch (error) {
    try { await appiumDown({ root, statePath, state, alive: options.alive, signal: options.signal, pause: options.pause, capture: options.capture, log }); }
    catch (cleanup) { throw new AggregateError([error, cleanup], `${runtime.label} startup and cleanup failed`); }
    throw error;
  }
}

/** The environment the server runs in, and the ports its setup runs processes through. */
async function serverHost(runtime: AppiumRuntime, root: string, options: AppiumUpOptions) {
  const { environment = process.env, abortSignal, log = console.log } = options;
  const env = await runtime.environment(environment);
  const appiumHome = env.APPIUM_HOME ||= await defaultAppiumHome(root, runtime.driver);
  const capture = cancellable(options.capture ?? ownedCapture(env, root, abortSignal), abortSignal);
  const foreground: Foreground = options.foreground ?? (async (command, args) => { await runOwnedProcess(command, args, { env, cwd: root, signal: abortSignal, onOutput: log }); });
  return { env, appiumHome, capture, foreground };
}

/** The recorded server when it is alive, answers and listens on `port`; none when nothing recorded is alive. */
async function reuseRecorded(runtime: AppiumRuntime, statePath: string, port: number, options: AppiumUpOptions): Promise<(AppiumState & { owned: false }) | undefined> {
  const { ready = appiumReady, alive = pidAlive, log = console.log } = options;
  let existing: AppiumState | undefined;
  try { existing = JSON.parse(await readFile(statePath, "utf8")); } catch {}
  if (!existing?.pid || !alive(existing.pid)) return undefined;
  if (!await ready(existing.url)) throw new Error(`Recorded ${runtime.label} process ${existing.pid} is running but not ready; ${runtime.notReadyHint}`);
  log(`[${runtime.logTag}:up] Reuse ${existing.url} (pid ${existing.pid})`);
  if (existing.port !== port) throw new Error(`Recorded ${runtime.label} port differs from configuration`);
  return { ...existing, owned: false };
}

type ServerLaunch = Readonly<{ root: string; port: number; env: NodeJS.ProcessEnv; appiumHome: string }>;

/** Spawns the server process with debug logging into a fresh log file. */
async function startServer(runtime: AppiumRuntime, { root, port, env, appiumHome }: ServerLaunch, background: Background = spawnOwnedProcess): Promise<AppiumState> {
  const appium = resolveAppiumEntry();
  const logDirectory = resolve(root, ".tmp", `${runtime.name}-runtime`);
  await mkdir(logDirectory, { recursive: true });
  const logPath = resolve(logDirectory, `${runtime.name}-${new Date().toISOString().replace(/[:.]/g, "-")}.log`);
  const url = `http://127.0.0.1:${port}/`;
  const args = [appium, "--address", "127.0.0.1", "--port", String(port), "--log-level", "warn:debug", "--log", logPath];
  const processState = await background(process.execPath, args, { env, cwd: root, logPath });
  return { pid: processState.pid, port, url, logPath, appiumHome };
}

/** Records the started server, then waits up to a minute for it to answer. */
async function awaitReady(runtime: AppiumRuntime, state: AppiumState, statePath: string, options: AppiumUpOptions): Promise<void> {
  const { ready = appiumReady, alive = pidAlive, pause = delay, log = console.log, abortSignal } = options;
  await mkdir(dirname(statePath), { recursive: true });
  await writeFile(statePath, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  for (let attempt = 0; attempt < 60; attempt++) {
    abortSignal?.throwIfAborted();
    if (!alive(state.pid)) throw new Error(`${runtime.label} exited before becoming ready; see ${state.logPath}`);
    if (await ready(state.url)) {
      log(`[${runtime.logTag}:up] Ready: ${state.url}; log: ${state.logPath}`);
      return;
    }
    await pause(1_000);
  }
  throw new Error(`${runtime.label} startup timed out; see ${state.logPath}`);
}

/** Stops the recorded Appium server if it is still this runtime's process; a failed stop keeps the record. */
export async function appiumDown(options: AppiumDownOptions = {}): Promise<void> {
  const { root = process.cwd(), alive = pidAlive, log = console.log } = options;
  const statePath = options.statePath ?? resolve(root, ".runtime/appium.json");
  const state = options.state ?? await recordedState(statePath);
  if (!state?.pid || !alive(state.pid)) {
    log("[appium:down] Appium is not running");
    await rm(statePath, { force: true });
    return;
  }
  const capture = options.capture ?? defaultCapture(process.env, root);
  const command = await capture("ps", ["-p", String(state.pid), "-o", "command="], { optional: true });
  if (!command.stdout.includes("appium") || !command.stdout.includes(String(state.port))) {
    log(`[appium:down] Recorded pid ${state.pid} no longer belongs to this Appium runtime`);
    await rm(statePath, { force: true });
    return;
  }
  log(`[appium:down] Stop ${state.url} (pid ${state.pid})`);
  await stopProcessGroup(state.pid, alive, options.signal ?? killGroup, options.pause ?? delay);
  // A failed stop retains the record so explicit shutdown can retry.
  await rm(statePath, { force: true });
}

async function recordedState(statePath: string): Promise<AppiumState | undefined> {
  try { return JSON.parse(await readFile(statePath, "utf8")) as AppiumState; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

/** SIGTERM, then SIGKILL, each followed by up to five seconds for the process to exit. */
async function stopProcessGroup(pid: number, alive: (pid: number) => boolean, signal: (pid: number, name: NodeJS.Signals) => void, pause: (ms: number) => Promise<void>): Promise<void> {
  for (const name of ["SIGTERM", "SIGKILL"] as const) {
    if (!alive(pid)) break;
    try { signal(pid, name); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
    for (let attempt = 0; attempt < 50 && alive(pid); attempt++) await pause(100);
  }
  if (alive(pid)) throw new Error(`Appium process ${pid} did not stop`);
}
