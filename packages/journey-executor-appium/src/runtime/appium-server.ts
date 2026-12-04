import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { Capture, Foreground } from "./process.js";

const require = createRequire(import.meta.url);

/**
 * appium's package.json declares `"bin": { "appium": "index.js" }` but
 * `"main": "./build/lib/main.js"` — the CLI (server + `driver` subcommands)
 * lives at the bin entry, not main.
 */
export function resolveAppiumEntry(): string {
  return require.resolve("appium/index.js");
}

/** The automation drivers this package pins, keyed by the name Appium lists them under. */
const automationDrivers = Object.freeze({
  uiautomator2: Object.freeze({ label: "UiAutomator2", package: "appium-uiautomator2-driver", home: (appium: string, driver: string) => `appium-${appium}-${driver}` }),
  xcuitest: Object.freeze({ label: "XCUITest", package: "appium-xcuitest-driver", home: (appium: string, driver: string) => `appium-${appium}-xcuitest-${driver}` })
});
export type AutomationDriver = keyof typeof automationDrivers;

export function isAutomationDriver(name: string): name is AutomationDriver {
  return Object.hasOwn(automationDrivers, name);
}

/** This package's own declared pins are the single source of truth — no separate manifest to drift. */
export async function ownAutomationVersions(driver: AutomationDriver): Promise<{ appium: string; driver: string }> {
  const driverPackage = automationDrivers[driver].package;
  const packageJsonPath = require.resolve("../../package.json");
  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8")) as { dependencies?: Record<string, string> };
  const appium = packageJson.dependencies?.appium;
  const version = packageJson.dependencies?.[driverPackage];
  if (!appium || !version) throw new Error(`${packageJsonPath} is missing its appium/${driverPackage} pins`);
  return { appium, driver: version };
}

/** The version-keyed APPIUM_HOME under `root`'s `.tmp/` that a driver is installed into unless APPIUM_HOME is set. */
export async function defaultAppiumHome(root: string, driver: AutomationDriver): Promise<string> {
  const versions = await ownAutomationVersions(driver);
  return resolve(root, ".tmp", automationDrivers[driver].home(versions.appium, versions.driver));
}

/**
 * Installs the pinned driver into appiumHome if it's missing,
 * and rejects a mismatched install.
 */
export async function ensureAutomationDriver(driver: AutomationDriver, { appiumHome, capture, foreground }: {
  appiumHome: string; capture: Capture; foreground: Foreground;
}): Promise<void> {
  await mkdir(appiumHome, { recursive: true });
  const { label, package: driverPackage } = automationDrivers[driver];
  const { driver: pinned } = await ownAutomationVersions(driver);
  const appium = resolveAppiumEntry();
  // `--source=local` installs from a directory; each driver package exports its own package.json.
  const driverSource = dirname(require.resolve(`${driverPackage}/package.json`));
  const installed = JSON.parse((await capture(process.execPath, [appium, "driver", "list", "--installed", "--json"], { timeout: 60_000 })).stdout) as
    Readonly<Record<string, { version: string } | undefined>>;
  const current = installed[driver];
  if (current && current.version !== pinned) {
    throw new Error(`APPIUM_HOME contains ${label} ${current.version}; expected ${pinned}`);
  }
  if (!current) await foreground(process.execPath, [appium, "driver", "install", "--source=local", driverSource]);
}
