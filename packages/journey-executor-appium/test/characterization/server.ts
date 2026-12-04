import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { JourneyPluginContext, ServicePlugin } from "@openuji/journey-plugin";
import { fileEvidenceStore } from "@openuji/journey-run-record/node";
import { appiumDown, appiumUp, type AppiumUpOptions } from "../../src/runtime/appium.js";
import { appiumIosUp } from "../../src/runtime/appium-ios.js";
import type { Capture } from "../../src/runtime/process.js";
import { journeyMeshPlugin as androidService } from "../../src/runtime/plugin.js";
import { journeyMeshPlugin as iosService } from "../../src/runtime/ios-plugin.js";
import type { Platform } from "./executor.js";
import { normalized, outcome } from "./normalize.js";

const require = createRequire(import.meta.url);
const pins = (require("../../package.json") as { dependencies: Record<string, string> }).dependencies;

/** Typed as the host sees a plugin after its dynamic import, so one table drives both platforms. */
const erased = (plugin: unknown) => plugin as ServicePlugin;
const platforms = {
  android: { up: appiumUp, service: erased(androidService), udid: "emulator-5554", stateFile: "appium.json", driver: "uiautomator2", driverPackage: "appium-uiautomator2-driver", legacy: ["android.env", "ANDROID_UDID"] },
  ios: { up: appiumIosUp, service: erased(iosService), udid: "SIM-1", stateFile: "appium-ios.json", driver: "xcuitest", driverPackage: "appium-xcuitest-driver", legacy: ["ios.env", "IOS_UDID"] }
} as const;

/** What the fake host answers: device presence, the installed driver, and which pids live and answer readiness. */
type World = {
  offline?: boolean;
  installedDriver?: string;
  /** Pids that are alive; the started server is pid 222. */
  live: Set<number>;
  ready(url: string): boolean;
  /** The started server never comes up. */
  stillborn?: boolean;
  /** Signals do not stop the process. */
  stuck?: boolean;
  /** `ps` reports a process that is not this Appium. */
  foreign?: boolean;
};

const put = async (path: string, value: string) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, value); };

/** Fakes every process boundary of the server lifecycle and records the calls in order. */
function host(platform: Platform, example: string, sdk: string, world: World) {
  const { udid, driver } = platforms[platform];
  const calls: unknown[] = [];
  const logs: string[] = [];
  const pauses = new Map<number, number>();
  let spawned = "";
  const capture: Capture = async (command, args, options) => {
    calls.push({ capture: [command, ...args], ...(options ? { options } : {}) });
    if (args.includes("get-state")) return { stdout: world.offline ? "offline\n" : "device\n", stderr: "" };
    if (command === "xcrun") return { stdout: JSON.stringify({ devices: { "iOS-26-2": [{ udid, state: world.offline ? "Shutdown" : "Booted" }] } }), stderr: "" };
    if (args.includes("--installed")) return { stdout: JSON.stringify(world.installedDriver ? { [driver]: { version: world.installedDriver } } : {}), stderr: "" };
    if (args.includes("command=")) return { stdout: world.foreign ? "node other.js\n" : `${spawned}\n`, stderr: "" };
    return { stdout: "", stderr: "" };
  };
  const options = {
    root: example, environment: { ANDROID_HOME: sdk, KEPT: "kept" }, devices: [udid], capture,
    foreground: async (command: string, args: readonly string[]) => { calls.push({ foreground: [command, ...args] }); },
    background: async (command: string, args: readonly string[], spawn: { env: NodeJS.ProcessEnv; cwd: string; logPath: string }) => {
      calls.push({ background: [command, ...args], ...spawn });
      spawned = [command, ...args].join(" ");
      if (!world.stillborn) world.live.add(222);
      return { pid: 222 };
    },
    ready: async (url: string) => { calls.push({ ready: url }); return world.ready(url); },
    alive: (pid: number) => world.live.has(pid),
    isPortAvailable: async (port: number) => { calls.push({ portAvailable: port }); return port !== 4700; },
    signal: (pid: number, name: NodeJS.Signals) => { calls.push({ signal: [pid, name] }); if (!world.stuck) world.live.delete(pid); },
    pause: async (ms: number) => { pauses.set(ms, (pauses.get(ms) ?? 0) + 1); },
    log: (line: string) => { logs.push(line); }
  } satisfies AppiumUpOptions;
  const transcript = () => {
    const paused = Object.fromEntries(pauses);
    pauses.clear();
    return { calls: calls.splice(0), logs: logs.splice(0), ...(Object.keys(paused).length ? { pauses: paused } : {}) };
  };
  return { options, transcript };
}

const world = (overrides: Partial<World> = {}): World => ({ live: new Set(), ready: () => true, ...overrides });

/** Each case runs in its own example directory against its own fake host. */
async function lifecycle(platform: Platform, root: string) {
  const { up, stateFile } = platforms[platform];
  const sdk = join(root, "sdk");
  await mkdir(sdk, { recursive: true });
  const at = (name: string) => join(root, name);
  const statePath = (example: string) => join(example, ".runtime", stateFile);
  const readState = async (example: string) => { try { return JSON.parse(await readFile(statePath(example), "utf8")) as unknown; } catch { return null; } };
  const step = async (example: string, fake: ReturnType<typeof host>, work: () => Promise<unknown>) => {
    const result = await outcome(work);
    return { ...result, ...fake.transcript(), state: await readState(example) };
  };
  const single = async (name: string, conditions: Partial<World>, overrides: Partial<AppiumUpOptions> = {}, recorded?: object) => {
    const example = at(name);
    if (recorded) await put(statePath(example), JSON.stringify(recorded));
    const fake = host(platform, example, sdk, world(conditions));
    return step(example, fake, () => up({ ...fake.options, ...overrides }));
  };

  const example = at("lifecycle");
  const fake = host(platform, example, sdk, world());
  const down = (overrides: object = {}) => appiumDown({ ...fake.options, statePath: statePath(example), ...overrides });
  const sequence = {
    start: await step(example, fake, () => up(fake.options)),
    reuse: await step(example, fake, () => up(fake.options)),
    otherPort: await step(example, fake, () => up({ ...fake.options, port: 4799 })),
    stop: await step(example, fake, () => down()),
    stopAgain: await step(example, fake, () => down())
  };
  const recorded = { pid: 111, port: 4799, url: "http://127.0.0.1:4799/" };
  return {
    sequence,
    recordedNotReady: await single("recorded-not-ready", { live: new Set([111]), ready: () => false }, {}, recorded),
    recordedDead: await single("recorded-dead", {}, {}, recorded),
    portInUse: await single("port-in-use", {}, { port: 4700 }),
    deviceOffline: await single("device-offline", { offline: true }),
    noDevices: await single("no-devices", {}, { devices: [] }),
    invalidPort: await single("invalid-port", {}, { port: 0 }),
    aborted: await single("aborted", {}, { abortSignal: AbortSignal.abort() }),
    driverInstalled: await single("driver-installed", { installedDriver: pins[platforms[platform].driverPackage] }),
    driverMismatch: await single("driver-mismatch", { installedDriver: "0.0.0" }),
    exitedBeforeReady: await single("exited-before-ready", { stillborn: true }),
    startupTimeout: await single("startup-timeout", { ready: () => false }),
    cleanupFails: await single("cleanup-fails", { ready: () => false, stuck: true }),
    stopForeign: await (async () => {
      const foreign = at("stop-foreign");
      await put(statePath(foreign), JSON.stringify(recorded));
      const other = host(platform, foreign, sdk, world({ live: new Set([111]), foreign: true }));
      return step(foreign, other, () => appiumDown({ ...other.options, statePath: statePath(foreign) }));
    })()
  };
}

/** The service plugin up to the point where it would start a process: options, outputs and device resolution. */
async function service(platform: Platform, root: string) {
  const { service: plugin, legacy: [legacyFile, legacyKey] } = platforms[platform];
  const example = join(root, "service");
  const context: JourneyPluginContext = {
    artifacts: fileEvidenceStore(example), observations: { async publish() {} }, configPath: join(example, "mesh.yaml"), testId: "test", componentId: "server",
    operations: [], env: {}, resolveOperation() { throw new Error("No operations"); }, resolvePath: (value) => join(example, value)
  };
  const start = async (inputs: Record<string, unknown>) => {
    const created = await plugin.create(await plugin.parse({}, context), context, { inputs });
    return outcome(async () => created.start({ signal: AbortSignal.abort() }));
  };
  const withoutLegacy = await start({});
  await put(join(example, ".runtime", legacyFile), "OTHER=1\n");
  const withoutLegacyKey = await start({});
  await put(join(example, ".runtime", legacyFile), `${legacyKey}=legacy-1\n`);
  return {
    name: (await plugin.create(await plugin.parse({}, context), context, { inputs: {} })).name,
    inputs: Object.keys(plugin.inputs ?? {}),
    optionalInputs: Object.fromEntries(Object.entries(plugin.optionalInputs ?? {}).map(([key, value]) => [key, value.id])),
    outputs: Object.fromEntries(Object.entries(plugin.outputs ?? {}).map(([key, value]) => [key, value.id])),
    parsed: {
      empty: await outcome(() => plugin.parse({}, context)),
      numberPort: await outcome(() => plugin.parse({ port: 4799 }, context)),
      stringPort: await outcome(() => plugin.parse({ port: "4799" }, context)),
      emptyPort: await outcome(() => plugin.parse({ port: "" }, context)),
      invalidPort: await outcome(() => plugin.parse({ port: "x" }, context)),
      unknownOption: await outcome(() => plugin.parse({ bogus: 1 }, context))
    },
    started: {
      withoutLegacy,
      withoutLegacyKey,
      withLegacy: await start({}),
      deviceWithoutUdid: await start({ devices: { touchpoint: { udid: "" } } }),
      withDevices: await start({ devices: { touchpoint: { udid: "device-1" } } })
    },
    stopConfigured: typeof plugin.stopConfigured
  };
}

/** The Appium server lifecycle and its service plugin, with every process boundary faked. */
export async function characterizeServer(platform: Platform) {
  const root = await mkdtemp(join(tmpdir(), `journey-appium-server-${platform}-`));
  try {
    const result = { lifecycle: await lifecycle(platform, root), service: await service(platform, root) };
    return normalized(result, [
      [root, "<root>"],
      [require.resolve("appium/index.js"), "<appium>"],
      [dirname(require.resolve(`${platforms[platform].driverPackage}/package.json`)), "<driver>"],
      [process.execPath, "<node>"]
    ]);
  } finally { await rm(root, { recursive: true, force: true }); }
}
