import { chromium, firefox, webkit, type LaunchOptions, type BrowserContextOptions } from "playwright";
import { booleanOption, defineExecutorPlugin, knownOptions, optionalString, optionsObject, positiveNumber, type MaterialisationInputs } from "@journey-mesh/plugin";
import { webClientContract, type WebJourneyClient } from "@journey-mesh/platform-web";
import type { JourneyPlanOperation } from "@journey-mesh/runner";
import { playwrightObservationContract } from "./observation-contract.js";
import { playwrightDiscoveryExecutor, playwrightExecutor, playwrightMaterialisingExecutor, type PlaywrightExecutorOptions } from "./index.js";
import { parsePlaywrightKeyboard } from "./keyboard.js";
import { accessibleNavigation } from "./materialisation/policies/accessible-navigation.js";
import type { InteractionPolicy } from "./materialisation/policy.js";
import { materialisationProviderVersion } from "./materialisation/provider.js";
import { parsePlaywrightTransientUi } from "./transient.js";

export type * from "./materialisation/policy.js";

const browsers = { chromium, firefox, webkit };

/**
 * Whether a browser context option decides which objects a page shows, what they are called or in which order they
 * come. Every option is listed, so a new one has to be classified before this package builds.
 */
const decidesStructure: Readonly<Record<keyof BrowserContextOptions, boolean>> = {
  colorScheme: true, contrast: true, deviceScaleFactor: true, forcedColors: true, geolocation: true, hasTouch: true, isMobile: true, javaScriptEnabled: true, locale: true,
  offline: true, permissions: true, reducedMotion: true, screen: true, timezoneId: true, userAgent: true, viewport: true,
  acceptDownloads: false, baseURL: false, bypassCSP: false, clientCertificates: false, extraHTTPHeaders: false, httpCredentials: false, ignoreHTTPSErrors: false, logger: false,
  proxy: false, recordHar: false, recordVideo: false, serviceWorkers: false, storageState: false, strictSelectors: false
};

type PolicySelection = Readonly<{ policy: string; options: unknown }>;

/** The `materialisation` option: one of the policies by name, and its options. Both have defaults. */
function policySelection(value: unknown, policies: ReadonlyMap<string, InteractionPolicy>): PolicySelection {
  const raw = optionsObject(value ?? {}, "materialisation");
  knownOptions(raw, ["policy", "options"]);
  const name = optionalString(raw.policy, "materialisation.policy") ?? accessibleNavigation.name;
  const policy = policies.get(name);
  if (!policy) throw new Error(`Unknown interaction policy ${name}; available: ${[...policies.keys()].join(", ")}`);
  try { return { policy: name, options: policy.parse(optionsObject(raw.options ?? {}, "materialisation.options")) }; }
  catch (error) { throw new Error(`Interaction policy ${name}: ${error instanceof Error ? error.message : "invalid options"}`); }
}

function parseSettings(options: Record<string, unknown>, policies: ReadonlyMap<string, InteractionPolicy>) {
  knownOptions(options, ["browser", "headless", "launchOptions", "contextOptions", "assertionTimeoutMs", "actionTimeoutMs", "navigationTimeoutMs", "keyboard", "transientUi", "materialisation"]);
  const browser = String(options.browser ?? "chromium");
  if (!Object.hasOwn(browsers, browser)) throw new Error("Unknown browser");
  return {
    browser: browser as keyof typeof browsers,
    headless: booleanOption(options.headless, true),
    launchOptions: options.launchOptions === undefined ? undefined : optionsObject(options.launchOptions, "launchOptions") as LaunchOptions,
    contextOptions: options.contextOptions === undefined ? undefined : optionsObject(options.contextOptions, "contextOptions") as BrowserContextOptions,
    assertionTimeoutMs: positiveNumber(options.assertionTimeoutMs, 30_000),
    actionTimeoutMs: positiveNumber(options.actionTimeoutMs, 30_000),
    navigationTimeoutMs: positiveNumber(options.navigationTimeoutMs, 30_000),
    keyboard: parsePlaywrightKeyboard(options.keyboard),
    transientUi: parsePlaywrightTransientUi(options.transientUi),
    materialisation: policySelection(options.materialisation, policies)
  };
}

const requireClient = (client: WebJourneyClient | undefined): WebJourneyClient => { if (!client) throw new Error("Playwright requires a client"); return client; };
const runtimeOptions = (
  { browser, materialisation: _policy, ...settings }: ReturnType<typeof parseSettings>,
  client: WebJourneyClient | undefined,
  executionObservers?: PlaywrightExecutorOptions["executionObservers"]
): PlaywrightExecutorOptions => ({ ...settings, client: requireClient(client), browserType: browsers[browser], ...(executionObservers ? { executionObservers } : {}) });

/**
 * The Playwright executor as a plugin. A project that brings interaction policies of its own exports the result as
 * its `journeyMeshPlugin`, and its configuration selects one by name.
 */
export const playwrightExecutorPlugin = ({ policies: own = [] }: Readonly<{ policies?: readonly InteractionPolicy[] }> = {}) => {
  const policies = new Map<string, InteractionPolicy>();
  for (const policy of [accessibleNavigation, ...own]) {
    if (policies.has(policy.name)) throw new Error(`There is more than one interaction policy ${policy.name}`);
    policies.set(policy.name, policy);
  }
  return defineExecutorPlugin({
    kind: "executor", observationContract: playwrightObservationContract, clientContract: webClientContract,
    parse: (options) => parseSettings(options, policies),
    validateOperations(settings, context, { client, selections }) {
      const checkedClient = requireClient(client);
      const executor = context.mode === "discovery"
        ? playwrightDiscoveryExecutor({ client: checkedClient, keyboard: settings.keyboard }, { record() {} })
        : playwrightExecutor({ client: checkedClient, keyboard: settings.keyboard });
      // While its ways are still to be derived, a transition without an observable target has nothing to check.
      const isOpen = (operation: JourneyPlanOperation) => context.mode === "materialise" && operation.kind === "transition" && !operation.observation;
      for (const operation of context.operations) if (!isOpen(operation)) executor.describeOperation?.(operation);
      for (const { operation, decision } of selections ?? []) executor.validateTransitionDecision?.(operation, decision);
    },
    create: (settings, _context, { client, observers }) => playwrightExecutor(runtimeOptions(settings, client, observers)),
    /**
     * `journey-mesh discover` builds this instead of `create`, with the same settings, so a suite's
     * browser, viewport, keyboard table and transientUi apply unchanged. Web only: it walks the
     * browser's focus order. Findings go to the host's port, never to a file of the executor's own.
     */
    discovery: {
      create: (settings, _context, { client }, { rediscover, findings }) =>
        playwrightDiscoveryExecutor(runtimeOptions(settings, client), { rediscover, record: (finding) => findings.record(finding) })
    },
    /** `journey-mesh materialise` builds this instead of `create`. Its provider sees the pages of the executor's live session. */
    materialisation: {
      inputs({ browser, launchOptions, contextOptions = {}, keyboard, transientUi, materialisation: { policy, options } }): MaterialisationInputs {
        return {
          policy: { name: policy, version: policies.get(policy)!.version, options },
          platform: {
            provider: materialisationProviderVersion, browser: { name: browser, channel: launchOptions?.channel ?? "" }, keyboard, transientUi,
            contextOptions: Object.fromEntries(Object.entries(contextOptions).filter(([name]) => decidesStructure[name as keyof BrowserContextOptions] !== false))
          }
        };
      },
      create: (settings, _context, { client }) =>
        playwrightMaterialisingExecutor(runtimeOptions(settings, client), { policy: policies.get(settings.materialisation.policy)!, options: settings.materialisation.options })
    }
  });
};

export const journeyMeshPlugin = playwrightExecutorPlugin();
