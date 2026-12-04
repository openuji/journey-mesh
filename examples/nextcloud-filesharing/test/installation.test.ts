import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runSuite } from "@openuji/journey-host";

const plugin = (name: string) => fileURLToPath(import.meta.resolve(name));
const fixture = (name: string) => fileURLToPath(new URL(`../../../packages/journey-host/test/fixtures/${name}.mjs`, import.meta.url));
const sha256 = (data: string) => createHash("sha256").update(data).digest("hex");

async function failedInstallation(root: string, services: Record<string, unknown>, env: NodeJS.ProcessEnv, platform: string, udid: string) {
  const path = join(root, "mesh.yaml");
  await writeFile(join(root, "model.json"), JSON.stringify({ journeys: ["selected"] }));
  await writeFile(path, JSON.stringify({
    kind: "suite", outputDir: "run", services, model: { use: fixture("model") },
    executors: { client: { use: fixture("executor"), options: { name: "client", log: "events" } } },
    modalitySelectors: { basic: { use: fixture("modality-selector") } },
    tests: { selected: { services: ["install"], journeys: [{ id: "step", executor: "client", source: "model.json", select: "selected" }],
      inputModes: [{ id: "manual", journeys: { step: "basic" } }] } }
  }));
  const run = await runSuite(path, { env });
  assert.equal(run.ok, false);
  assert.match(run.errors.map((error) => error.message).join("\n"), new RegExp(`Installed application differs on ${udid}`));
  assert.equal(run.tests.length, 0);
  const manifest = JSON.parse(await readFile(join(root, "run/run.json"), "utf8"));
  const file = run.files.find((entry) => entry.format === `journey-mesh/${platform}-installation`);
  assert.ok(file);
  assert.equal(file.href, `services/install/${platform}-installation/${udid}.json`);
  assert.deepEqual(manifest.files.find((entry: { href: string }) => entry.href === file.href), file);
  return JSON.parse(await readFile(join(root, "run", file.href), "utf8"));
}

test("Android binds, installs and verifies on the same ADB server and publishes a failed comparison", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "android-install-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "platform-tools"));
  await mkdir(join(root, "build-tools/35"), { recursive: true });
  await writeFile(join(root, "platform-tools/adb"), [
    "#!/bin/sh", 'echo "$ADB_SERVER_SOCKET|$*" >> "${0%/*}/commands"',
    'case "$*" in', '  *sys.boot_completed) echo 1 ;;', '  *ro.build.version.sdk) echo 35 ;;',
    '  *"install -r "*) exit 0 ;;', '  *"pm path "*) echo package:/device/base.apk ;;',
    '  *"pull /device/base.apk "*) printf observed > "$5" ;;', '  *) exit 2 ;;', "esac"
  ].join("\n"), { mode: 0o755 });
  await writeFile(join(root, "build-tools/35/aapt2"), `#!/bin/sh\necho "package: name='org.fixture' versionCode='1' versionName='1.0'"\n`, { mode: 0o755 });
  await writeFile(join(root, "expected.apk"), "expected");
  const udid = "emulator-5554";
  const socket = "tcp:fixture:5038";
  const services = {
    devices: { use: plugin("@openuji/journey-service-android/external"), options: { udid } },
    app: { use: plugin("@openuji/journey-service-android/pinned-apk"), options: {
      path: "expected.apk", url: "https://example.invalid/fixture.apk", sha256: sha256("expected")
    } },
    install: { use: plugin("@openuji/journey-service-android/install"), inputs: {
      application: { service: "app", output: "apk" }, devices: { service: "devices", output: "devices" }
    } }
  };
  const comparison = await failedInstallation(root, services, { ...process.env, ANDROID_HOME: root, ADB_SERVER_SOCKET: socket }, "android", udid);
  const metadata = { package: "org.fixture", versionCode: 1, versionName: "1.0" };
  assert.deepEqual(comparison, { version: 1, udid, matches: false,
    expected: { ...metadata, sha256: sha256("expected") }, observed: { ...metadata, sha256: sha256("observed") } });
  const commands = (await readFile(join(root, "platform-tools/commands"), "utf8")).trim().split("\n");
  assert.deepEqual(commands.map((line) => line.split(" ").slice(0, 3).join(" ")), ["shell", "shell", "install", "shell", "pull"].map((cmd) => `${socket}|-s ${udid} ${cmd}`));
});

test("iOS publishes both bundle identities when installation fails verification before executor startup", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ios-install-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  async function bundle(name: string, version: string) {
    const path = join(root, name);
    const info = JSON.stringify({ CFBundleIdentifier: "org.fixture", CFBundleVersion: version, CFBundleShortVersionString: "1.0" });
    await mkdir(path);
    await writeFile(join(path, "Info.plist"), info);
    return { bundleId: "org.fixture", bundleVersion: version, bundleShortVersionString: "1.0", sha256: sha256(`file:Info.plist\0${Buffer.byteLength(info)}\0${info}`) };
  }
  const expected = await bundle("expected.app", "1");
  const observed = await bundle("observed.app", "2");
  const udid = "SIM-001";
  await writeFile(join(root, "xcrun"), [
    "#!/bin/sh", 'case "$*" in', '  "simctl install SIM-001 "*) exit 0 ;;',
    '  "simctl get_app_container SIM-001 org.fixture app") echo "${0%/*}/observed.app" ;;', '  *) exit 2 ;;', "esac"
  ].join("\n"), { mode: 0o755 });
  const services = {
    fixture: { use: fileURLToPath(new URL("./fixtures/ios-install-inputs.mjs", import.meta.url)), options: {
      application: { path: join(root, "expected.app"), ...expected },
      devices: { default: { udid, simulator: "fixture", deviceType: "iPhone", runtime: "iOS", platformVersion: "26.0" } }
    } },
    install: { use: plugin("@openuji/journey-service-ios/install"), inputs: {
      application: { service: "fixture", output: "application" }, devices: { service: "fixture", output: "devices" }
    } }
  };
  const comparison = await failedInstallation(root, services, { ...process.env, PATH: root + ":" + process.env.PATH }, "ios", udid);
  assert.deepEqual(comparison, { version: 1, udid, matches: false, expected, observed });
});
