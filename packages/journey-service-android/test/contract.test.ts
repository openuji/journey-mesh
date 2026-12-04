/** The command-line contract of journey-service-android; CI workflows and third-party tools rely on it. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

const exec = promisify(execFile);
const bin = fileURLToPath(new URL("../bin/journey-service-android.mjs", import.meta.url));
const contract = fileURLToPath(new URL("../contract/journey-service-android.help.txt", import.meta.url));
const fails = (args: readonly string[], code: number, stderr: RegExp) => assert.rejects(exec(process.execPath, [bin, ...args]), (error: unknown) => {
  const failure = error as { code: number; stderr: string };
  assert.equal(failure.code, code);
  assert.match(failure.stderr, stderr);
  return true;
});

test("--help matches contract/journey-service-android.help.txt (UPDATE_CLI_CONTRACT=1 pnpm test rewrites it)", async () => {
  const { stdout } = await exec(process.execPath, [bin, "--help"]);
  if (process.env.UPDATE_CLI_CONTRACT) { await mkdir(dirname(contract), { recursive: true }); await writeFile(contract, stdout); }
  assert.equal(stdout, await readFile(contract, "utf8"));
});

test("exit 2 for argument errors, exit 1 when the configuration fails the check", async () => {
  await fails(["android", "verify", "mesh.yaml"], 2, /^Unknown command "android verify": use "android check"\./);
  await fails(["android", "check"], 2, /^Missing arguments for android check\.\nUsage: journey-service-android android check <config\.yaml>/);
  await fails(["android", "check", "mesh.yaml", "--service"], 2, /^Missing value for --service\./);
  await fails(["android", "check", "mesh.yaml", "--locale", "en-US"], 2, /^Unknown option --locale for android check\./);
  await fails(["android", "check", fileURLToPath(new URL("./missing.yaml", import.meta.url))], 1, /missing\.yaml/);
});

test("android check defaults to android, supports another service and locale, and writes deviceProfile", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "android-contract-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "mesh.yaml"), output = join(directory, "github-output");
  const component = { use: "unused" };
  const service = { ...component, options: { api: 35, avd: "test", image: "system-images;android-35;google_apis;x86_64", deviceProfile: "pixel_6" } };
  await writeFile(path, JSON.stringify({
    kind: "suite", model: component, executors: { stub: component }, modalitySelectors: { default: component },
    services: { android: service, localized: { ...service, options: { ...service.options, locale: "en-US" } } },
    tests: { task: { journeys: [{ id: "task", source: "unused", select: "task", executor: "stub" }],
      inputModes: [{ id: "default", journeys: { task: "default" } }] } }
  }));
  const { stdout } = await exec(process.execPath, [bin, "android", "check", path]);
  assert.equal(stdout, "Android target's API level and system image agree (services.android).\n");
  await exec(process.execPath, [bin, "android", "check", path, "--service", "localized", "--require-locale", "en-US", "--github-output"],
    { env: { ...process.env, GITHUB_OUTPUT: output } });
  assert.equal(await readFile(output, "utf8"), "api-level=35\ntarget=google_apis\narch=x86_64\ndeviceProfile=pixel_6\n");
  await fails(["android", "check", path, "--require-locale", "en-US"], 1, /^services.android.options.locale is unset; expected en-US/);
});
