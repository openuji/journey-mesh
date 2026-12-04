import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExecutorDependencies, ExecutorPlugin, JourneyPluginContext } from "@openuji/journey-plugin";
import { fileEvidenceStore } from "@openuji/journey-run-record/node";
import type { JourneyPlanOperation } from "@openuji/journey-runner";
import { journeyMeshPlugin as androidPlugin } from "../../src/plugin.js";
import { journeyMeshPlugin as iosPlugin } from "../../src/ios-plugin.js";
import type { Platform } from "./executor.js";
import { normalized, outcome } from "./normalize.js";

const operation = (touchpointId: string): JourneyPlanOperation => ({
  id: `op-${touchpointId}`, sequence: 0, kind: "control-flow", actorId: "actor", touchpointId,
  entry: { id: "entry", stateId: "state" }, transition: { id: "flow", from: "state", to: "state" }
});
const client = Object.freeze({ name: "client", resolveEntry: () => Object.freeze({ kind: "application" as const }), resolveTransitionValue: () => undefined });

/** Typed as the host sees a plugin after its dynamic import, so one table drives both platforms. */
const erased = (plugin: unknown) => plugin as ExecutorPlugin;
const platforms = {
  android: {
    plugin: erased(androidPlugin),
    pinned: {
      apkDirectory: "./.android",
      application: { apk: "app.apk", url: "https://example.test/app.apk", sha256: "abc", package: "com.example", activity: "Main" },
      devices: { touchpoint: { udid: "emulator-5554", capabilities: { "appium:x": 1 } } }
    },
    artifactOption: { apk: "/abs/app.apk" },
    identity: { package: "com.example", activity: "Main" },
    built: { path: "/built.apk", sha256: "abc", package: "com.example", versionCode: 1, versionName: "1.0" },
    otherBuilt: { path: "/built.apk", sha256: "abc", package: "com.other", versionCode: 1, versionName: "1.0" },
    pool: { alice: { udid: "emulator-5554", avd: "a", api: 35 } }
  },
  ios: {
    plugin: erased(iosPlugin),
    pinned: {
      appDirectory: "./.ios",
      application: { app: "App.app", sha256: "abc", bundleId: "com.example" },
      devices: { touchpoint: { udid: "SIM-1", capabilities: { "appium:x": 1 } } }
    },
    artifactOption: { app: "/abs/App.app" },
    identity: { bundleId: "com.example" },
    built: { path: "/Built.app", sha256: "abc", bundleId: "com.example", bundleVersion: "1", bundleShortVersionString: "1.0" },
    otherBuilt: { path: "/Built.app", sha256: "abc", bundleId: "com.other", bundleVersion: "1", bundleShortVersionString: "1.0" },
    pool: { alice: { udid: "SIM-1", simulator: "a", deviceType: "iPhone", runtime: "iOS-26-2", platformVersion: "26.2" } }
  }
} as const;

/** The settings each platform plugin parses, and every refusal from parse, validateOperations and create. */
export async function characterizePlugin(platform: Platform) {
  const { plugin, pinned, artifactOption, identity, built, otherBuilt, pool } = platforms[platform];
  const directory = await mkdtemp(join(tmpdir(), `journey-appium-plugin-${platform}-`));
  try {
    const context = (operations: readonly JourneyPlanOperation[] = []): JourneyPluginContext => ({
      artifacts: fileEvidenceStore(directory), observations: { async publish() {} }, configPath: join(directory, "mesh.yaml"), testId: "test", componentId: "executor",
      operations, env: {}, resolveOperation() { throw new Error("No operations"); }, resolvePath: (value) => join(directory, value)
    });
    const parse = (options: Record<string, unknown>, names: readonly string[] = [], operations: readonly JourneyPlanOperation[] = []) =>
      outcome(() => plugin.parse(options, context(operations), { names }));
    const inputs = ["application", "server", "devices"];
    const replaced = { application: identity, devices: { touchpoint: { device: "alice" } } };
    const parsed = {
      pinned: await parse(pinned),
      artifactOption: await parse({ ...pinned, ...artifactOption }),
      tuned: await parse({ ...pinned, endpoint: "https://appium.example:8443/wd/hub", assertionTimeoutMs: 5000, pollIntervalMs: 50 }),
      replacedByInputs: await parse(replaced, inputs),
      unknownOption: await parse({ ...pinned, bogus: 1 }),
      unknownApplicationKey: await parse({ ...pinned, application: { ...pinned.application, extra: "x" } }),
      artifactConflictsWithInput: await parse({ ...replaced, application: { ...identity, sha256: "abc" } }, inputs),
      endpointConflictsWithServer: await parse({ ...replaced, endpoint: "http://127.0.0.1:4723/" }, inputs),
      deviceWithoutDevicesInput: await parse({ ...pinned, devices: { touchpoint: { device: "alice" } } }),
      udidAndDevice: await parse({ ...replaced, devices: { touchpoint: { udid: "x", device: "alice" } } }, inputs),
      nonHttpEndpoint: await parse({ ...pinned, endpoint: "ftp://appium.example/" }),
      credentialedEndpoint: await parse({ ...pinned, endpoint: "http://user:secret@appium.example/" }),
      missingTouchpoint: await parse(pinned, [], [operation("other")]),
      missingIdentity: await parse({ ...pinned, application: { ...pinned.application, ...Object.fromEntries(Object.keys(identity).map((key) => [key, undefined])) } })
    };
    const settings = await plugin.parse(replaced, context(), { names: inputs });
    const create = (dependencies: Partial<ExecutorDependencies>) =>
      outcome(async () => (await plugin.create(settings, context(), { client, observers: [], inputs: {}, ...dependencies })).name);
    const values = { application: built, server: { url: "http://127.0.0.1:4799/" }, devices: pool };
    return normalized({
      parsed,
      validateWithoutClient: await outcome(() => plugin.validateOperations!(settings, context(), {})),
      created: {
        withInputs: await create({ inputs: values }),
        withoutClient: await create({ client: undefined, inputs: values }),
        otherApplication: await create({ inputs: { ...values, application: otherBuilt } }),
        missingApplication: await create({ inputs: { ...values, application: undefined } }),
        missingPoolDevice: await create({ inputs: { ...values, devices: {} } }),
        remoteServer: await create({ inputs: { ...values, server: { url: "http://appium.example:4723/" } } })
      }
    }, [[directory, "<dir>"]]);
  } finally { await rm(directory, { recursive: true, force: true }); }
}
