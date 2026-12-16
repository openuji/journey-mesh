// Editor's-draft CompositionTransitions against real local pages in Chromium. The sticky header opens a body category
// through its keyboard materialization, by a custom resolver from a model extension, while the header and the footer
// stay; a page that shows the wrong body, or loses the header, fails. The website, with the default Scenario resolver
// and no configuration, opens a category from its retained Header and submits the category's form. Set
// JOURNEY_MESH_CHROMIUM to use an installed Chromium executable.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { entryOpeningOf, keyboardInputModalityId, pointAtMoveKindId, pointerInputModalityId, type JourneyPlan, type TransitionPlanOperation } from "@journey-mesh/execution-model";
import { testPassed } from "@journey-mesh/run-record";
import { readRunRecord } from "@journey-mesh/run-record/node";
import { runJourney, type JourneyEnvironment, type RunResult } from "@journey-mesh/runner";
import type { Browser } from "playwright";
import { parse, stringify } from "yaml";
import { defaultPlaywrightKeyboard, playwrightExecutor, playwrightShortcutExtension, type PlaywrightKeyboard } from "../../executor-playwright/src/index.js";
import { journeyMeshPlugin as focusExtension } from "../../focus/src/extension.js";
import { focusRestoreObserver } from "../../focus/src/observer.js";
import { keyboardOnlyModalitySelector } from "../../modality-selectors/src/index.js";
import { candidateRef, type ProposedStep, type Resolver } from "../../model-ujg/src/extension.js";
import { compileUjgJourneyPlan, type CompileUjgJourneyPlanOptions } from "../../model-ujg/src/index.js";
import { find } from "../../model-ujg/test/ed-fixtures.js";
import { dialogSelect, websiteSelect, withSelect } from "../../model-ujg/test/support/resolvers.js";
import { isOperabilityOutput, operabilityObserver } from "../../observer-operability/src/index.js";
import { loadSuiteModel } from "../src/assemble.js";
import { compileTest } from "../src/compile.js";
import { loadSuiteConfig } from "../src/config/load.js";
import { runSuite } from "../src/index.js";
import { inputModeFingerprints, testFingerprints } from "../src/materialisation/compatibility.js";
import { openTest } from "../src/materialisation/materialise.js";
import { newRecord, pathOf, publication } from "../src/materialisation/record.js";
import { pluginLoader } from "../src/plugins/loader.js";
import { journeyMeshPlugin as websiteExtension } from "./fixtures/ujg-website-extension.js";
import { splitMaterializationsFromDocument } from "./support/derived-ujg.js";

const { chromium } = createRequire(new URL("../../executor-playwright/package.json", import.meta.url))("playwright") as typeof import("playwright");
const packages = fileURLToPath(new URL("../../", import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`../../model-ujg/test/fixtures/ed/executable/${name}`, import.meta.url));

let browser: Browser;
let directory: string;
let header: JourneyPlan;
let website: JourneyPlan;
let dialog: JourneyPlan;
let dialogChecked: JourneyPlan;
let dialogsChecked: JourneyPlan;
let guardedChecked: JourneyPlan;
let adjacentPages: JourneyPlan;
let adjacentRoundTrip: JourneyPlan;
const prefixEntries = <T,>(prefix: string, entries: Readonly<Record<string, T>> = {}) =>
  Object.fromEntries(Object.entries(entries).map(([key, value]) => [`${prefix}/${key}`, value]));

let compileFixture: (source: string, journeyId: string, options?: Omit<CompileUjgJourneyPlanOptions, "journeyId" | "resolvers" | "checkProviders">) => Promise<JourneyPlan>;
before(async () => {
  browser = await chromium.launch({ headless: true, ...(process.env.JOURNEY_MESH_CHROMIUM ? { executablePath: process.env.JOURNEY_MESH_CHROMIUM } : {}) });
  directory = await mkdtemp(join(tmpdir(), "ujg-ed-browser-"));
  const testExt = await websiteExtension.create(undefined, {} as never);
  const focusExt = await focusExtension.create(undefined, {} as never);
  const resolvers = { ...prefixEntries("test", testExt.resolvers), ...prefixEntries("focus", focusExt.resolvers) };
  const checkProviders = { ...prefixEntries("test", testExt.checks), ...prefixEntries("focus", focusExt.checks) };
  compileFixture = (source, journeyId, options = {}) => compileUjgJourneyPlan(source, { journeyId, resolvers, checkProviders, ...options });
  header = await compileFixture(fixture("header.yamlld"), "urn:scenario:browse", withSelect([
    { observe: "urn:state:overview" }, { observe: "urn:state:footer" }, { observe: "urn:state:header" },
    { target: "urn:state:category" },
    { observe: "urn:state:footer" }, { observe: "urn:state:header" }
  ]));
  website = await compileFixture(fixture("website.yamlld"), "urn:scenario:website", withSelect(websiteSelect));
  dialog = await compileFixture(fixture("dialog.yamlld"), "urn:scenario:share", withSelect(dialogSelect));
  dialogChecked = await compileFixture(fixture("dialog.yamlld"), "urn:scenario:share", { ...withSelect(dialogSelect), checks: ["focus/restore"] });
  const invocations = { resolver: { use: "focus/invocations" }, checks: ["focus/restore"] };
  dialogsChecked = await compileFixture(fixture("dialogs.yamlld"), "urn:journey:app", invocations);
  guardedChecked = await compileFixture(fixture("guarded-dialog.yamlld"), "urn:journey:app", invocations);
  adjacentPages = await compileFixture(fixture("adjacent-pages.yamlld"), "urn:scenario:checkout-pages", withSelect([{ target: "urn:state:delivery-info" }]));
  const roundTripResolver: Resolver = {
    name: "round-trip",
    resolve({ kernel }) {
      const open = { entry: "urn:entry:app", session: { personaId: "urn:persona:shopper", touchpointId: "urn:touchpoint:web" } };
      let config = kernel.open(open);
      const steps: ProposedStep[] = [{ open }];
      for (const direction of ["forward", "backward"] as const) {
        const move = kernel.candidates(config).find((c) => c.edge === "urn:adjacent:summary-delivery" && c.direction === direction)!;
        steps.push({ move: candidateRef(move), session: open.session });
        config = kernel.apply(config, move);
      }
      return [{ name: "round-trip", steps }];
    }
  };
  adjacentRoundTrip = await compileUjgJourneyPlan(fixture("adjacent-pages.yamlld"), {
    resolver: { use: "round-trip" },
    resolvers: { "round-trip": roundTripResolver }
  });
});
after(async () => {
  await browser?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

const headerPage = (onOpen: string) => `<title>Site</title>
<section role="region" aria-label="Header navigation" id="header"><button id="open">Open category</button> <button>Back to overview</button></section>
<section role="region" aria-label="Overview" id="overview"><p>All categories</p></section>
<section role="region" aria-label="Category" id="category" hidden><p>One category</p></section>
<section role="region" aria-label="Footer"><p>Imprint</p></section>
<script>document.getElementById("open").addEventListener("click", () => { ${onOpen} });</script>`;

const websitePage = (onSubmit: string) => `<title>Website</title>
<section role="region" aria-label="Header navigation" id="header"><button id="open">Open category</button></section>
<section role="region" aria-label="Overview" id="overview"><p>All categories</p></section>
<section role="region" aria-label="Category" id="category" hidden><form><button type="button" id="submit">Submit form</button></form></section>
<section role="region" aria-label="Form sent" id="sent" hidden><p>Thank you</p></section>
<script>
document.getElementById("open").addEventListener("click", () => { overview.hidden = true; category.hidden = false; });
document.getElementById("submit").addEventListener("click", () => { ${onSubmit} });
</script>`;

const dialogPage = (onOpen: string, onClose: string) => `<title>Share page</title>
<section role="region" aria-label="Share page" id="page"><button id="share">Share</button></section>
<dialog aria-label="Share dialog" id="shareDialog"><p>Share this page</p><button id="close">Close</button></dialog>
<script>
document.getElementById("share").addEventListener("click", () => { ${onOpen} });
document.getElementById("close").addEventListener("click", () => { ${onClose} });
</script>`;

function selectInputModality(operation: TransitionPlanOperation) {
  if (operation.interaction.kind !== "input") throw new Error(`Transition ${operation.transition.id} requires no user input`);
  const inputModalityProfile = operation.interaction.requiredInputModalityProfiles?.[0];
  if (!inputModalityProfile) throw new Error(`Transition ${operation.transition.id} has no required InputModalityProfile`);
  const modality = inputModalityProfile.modalities[0]!;
  const materialization = operation.interaction.materializations.find((item) => item.modality.id === modality.id);
  return { inputModeId: "keyboard", inputModalityProfile, modality, ...(materialization ? { materialization } : {}) };
}

/** The Graph node of the operation that failed. */
const failedAt = (result: RunResult) =>
  result.evidence.executions[0]!.operations.find((operation) => operation.outcome.kind === "failed")?.source?.references?.graphNodeId;

async function run(name: string, plan: JourneyPlan, html: string) {
  const file = join(directory, `${name}.html`);
  await writeFile(file, html);
  const opened: string[] = [];
  const client = Object.freeze({
    name: "local-page",
    resolveEntry(operation: Parameters<typeof entryOpeningOf>[0]) {
      opened.push(entryOpeningOf(operation)!.entryBinding.value);
      return Object.freeze({ kind: "url" as const, url: pathToFileURL(file).href });
    },
    resolveTransitionValue: () => undefined
  });
  const result = await runJourney({ runId: name, plan, inputModes: [{ id: "keyboard", selectInputModality }], executor: playwrightExecutor({ client, browser, assertionTimeoutMs: 1_500 }) });
  return { result, opened };
}

test("the header opens a category through its keyboard path; header and footer stay", async () => {
  const { result, opened } = await run("correct", header, headerPage("overview.hidden = true; category.hidden = false;"));
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(opened, ["site.page"]);
});

test("a page that keeps the wrong body fails at the destination check", async () => {
  const { result } = await run("wrong-target", header, headerPage(""));
  assert.equal(result.ok, false);
  assert.equal(failedAt(result), "urn:state:category");
});

test("a page that loses the retained header fails at the retention check", async () => {
  const { result } = await run("lost-header", header, headerPage("overview.hidden = true; category.hidden = false; header.hidden = true;"));
  assert.equal(result.ok, false);
  assert.equal(failedAt(result), "urn:state:header");
});

test("the website with no configuration opens a category from the retained Header and submits its form", async () => {
  const { result, opened } = await run("website", website, websitePage("category.hidden = true; sent.hidden = false;"));
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(opened, ["site.website"]);
});

test("a website whose form does not send fails at the state after Submit", async () => {
  const { result } = await run("website-unsent", website, websitePage(""));
  assert.equal(result.ok, false);
  assert.equal(failedAt(result), "urn:state:sent");
});

test("a modal dialog invocation opens once, observes the dialog without observing the suspended page, closes and observes the page again", async () => {
  const nodes = dialog.operations.map((operation) => operation.source?.references?.graphNodeId);
  const invokeAt = nodes.indexOf("urn:inv:open-share");
  const closeAt = nodes.indexOf("urn:t:close");
  assert.ok(invokeAt > 0 && closeAt > invokeAt);
  assert.ok(!nodes.slice(invokeAt + 1, closeAt).includes("urn:state:page"), "suspended source must not be observed while invocation runs");
  const { result, opened } = await run("dialog-ok", dialog, dialogPage("shareDialog.showModal();", "shareDialog.close();"));
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(opened, ["site.dialog-page"]);
});

test("a broken modal dialog fails explicitly at the missing dialog or missing post-close page state", async () => {
  const unopened = await run("dialog-unopened", dialog, dialogPage("", "shareDialog.close();"));
  assert.equal(unopened.result.ok, false);
  assert.equal(failedAt(unopened.result), "urn:state:dialog");
  const brokenClose = await run("dialog-broken-close", dialog, dialogPage("shareDialog.showModal();", "shareDialog.close(); page.hidden = true;"));
  assert.equal(brokenClose.result.ok, false);
  assert.equal(failedAt(brokenClose.result), "urn:state:page");
});

type CheckedRunOptions = Readonly<{ selectModality?: typeof selectInputModality; keyboard?: PlaywrightKeyboard; environment?: JourneyEnvironment }>;

/** Runs `plan` with the focus-restore observer against the page every entry opens at `url`, and derives the verdict. */
async function runChecked(name: string, plan: JourneyPlan, url: string, options: CheckedRunOptions = {}) {
  const client = Object.freeze({
    name: "local-page",
    resolveEntry: () => Object.freeze({ kind: "url" as const, url }),
    resolveTransitionValue: () => undefined
  });
  const observer = focusRestoreObserver();
  const result = await runJourney({
    runId: name,
    plan,
    inputModes: [{ id: "mode", selectInputModality: options.selectModality ?? selectInputModality }],
    executor: playwrightExecutor({
      client, browser, executionObservers: [observer], assertionTimeoutMs: 1_500,
      ...(options.keyboard ? { keyboard: options.keyboard } : {})
    }),
    ...(options.environment ? { environment: options.environment } : {})
  });
  const output = observer.output(result);
  const checkObservers = Object.fromEntries((plan.checks ?? []).map((check) => [check.id, output.id]));
  const ok = testPassed({ plan, checkObservers, result, observers: [output], observerErrors: result.observerErrors ?? [] });
  return { result, output, ok, check: output.checks?.[0] };
}

async function runCheckedBrowser(name: string, plan: JourneyPlan, html: string, options: CheckedRunOptions = {}) {
  const file = join(directory, `${name}.html`);
  await writeFile(file, html);
  return runChecked(name, plan, pathToFileURL(file).href, options);
}

const shareDialogHtml = (title: string, body: string, script: string, sectionStyle = "") => `<title>${title}</title>
<section role="region" aria-label="Share page"${sectionStyle ? ` style="${sectionStyle}"` : ""}>${body}</section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>${script}</script>`;

function assertCheckFailed(
  run: Awaited<ReturnType<typeof runCheckedBrowser>>,
  message: RegExp,
  label = ""
): void {
  const prefix = label ? `${label}: ` : "";
  assert.equal(run.result.ok, true, `${prefix}${JSON.stringify(run.result.errors)}`);
  assert.equal(run.ok, false, `${prefix}expected check failure to fail the test`);
  assert.equal(run.check?.status, "failed", `${prefix}expected check status "failed"`);
  assert.match(run.check?.message ?? "", message, `${prefix}unexpected check failure message`);
}

function pointerDialogPlan(moveToUnrelated = false): JourneyPlan {
  const pointerModality = { id: pointerInputModalityId };
  const cloned = structuredClone(dialogChecked) as JourneyPlan;
  const invoke = cloned.operations[1] as TransitionPlanOperation;
  const shareLocator = invoke.observation!.bindings[0]!.locators[0]!;
  const unrelatedLocator = { ...shareLocator, id: "urn:loc:other", role: "button", accessibleName: "Other" };
  const close = cloned.operations[3] as TransitionPlanOperation;
  const closeLocator = close.observation!.bindings[0]!.locators[0]!;
  const pointerProfile = { id: "urn:profile:pointer", modalities: [pointerModality] };
  (invoke as { interaction: unknown }).interaction = {
    kind: "input",
    requiredInputModalityProfiles: [pointerProfile],
    materializations: [{
      id: "urn:mat:pointer-share", transitionId: invoke.transition.id, modality: pointerModality,
      steps: [
        { id: "move-share", kind: "move", moveKind: { id: pointAtMoveKindId, type: "move" }, locator: moveToUnrelated ? unrelatedLocator : shareLocator },
        { id: "act-share", kind: "activation", ...(moveToUnrelated ? {} : { locator: shareLocator }) }
      ]
    }]
  };
  (close as { interaction: unknown }).interaction = {
    kind: "input",
    requiredInputModalityProfiles: [pointerProfile],
    materializations: [{
      id: "urn:mat:pointer-close", transitionId: close.transition.id, modality: pointerModality,
      steps: [
        { id: "move-close", kind: "move", moveKind: { id: pointAtMoveKindId, type: "move" }, locator: closeLocator },
        { id: "act-close", kind: "activation", locator: closeLocator }
      ]
    }]
  };
  return cloned;
}

/**
 * A host-managed suite run (`runSuite` with real plugins and Chromium) of one journey item against local pages. The
 * client opens every entry at `url` and appends the binding of each opening it resolves to `openings`; `observers`
 * are further executor observer plugins.
 */
type HostSuite = Readonly<{
  url: string; source: string; select: string; openings?: string; focus?: boolean;
  /** A resolver of the test model extension; omitted, the model's default. */
  resolver?: Readonly<{ use: string; policies?: Readonly<Record<string, string>>; options?: Readonly<Record<string, unknown>> }>;
  observers?: readonly Readonly<{ use: string; options?: Record<string, unknown> }>[];
}>;

async function runHostSuite(name: string, suite: HostSuite) {
  const clientPlugin = join(directory, "local-file-client.mjs");
  await writeFile(clientPlugin, `
import { appendFileSync } from "node:fs";
import { webClientContract } from ${JSON.stringify(import.meta.resolve("@journey-mesh/platform-web"))};
export const journeyMeshPlugin = {
  kind: "client",
  clientContract: webClientContract,
  parse(options) { return options; },
  structureInputs() { return {}; },
  create(options) {
    return {
      name: "local-file",
      resolveEntry(operation) {
        if (options.openings) appendFileSync(options.openings, (operation.entryOpening ?? operation).entryBinding.value + "\\n");
        return { kind: "url", url: options.url };
      },
      resolveTransitionValue: () => undefined
    };
  }
};
`);
  const rawText = await readFile(suite.source, "utf8");
  const rawDoc = (/^\s*[{[]/.test(rawText) ? JSON.parse(rawText) : parse(rawText)) as Record<string, unknown> & { nodes?: Record<string, unknown>[] };
  const { stripped, materialisations } = splitMaterializationsFromDocument(rawDoc);
  const strippedSource = join(directory, `${name}-source.yamlld`);
  const materialisationFile = `${name}-mat.yamlld`;
  await writeFile(strippedSource, stringify(stripped));
  const configPath = join(directory, `${name}.yaml`);
  const outputDir = join(directory, `out-${name}`);
  const focus = suite.focus === true;
  const observers = [...(focus ? [{ use: join(packages, "focus/src/observer.ts") }] : []), ...(suite.observers ?? [])];
  const extensions = [
    ...(focus ? [{ id: "focus", use: join(packages, "focus/src/extension.ts") }] : []),
    ...(suite.resolver ? [{ id: "test", use: join(packages, "host/test/fixtures/ujg-website-extension.ts") }] : [])
  ];
  await writeFile(configPath, stringify({
    kind: "suite", outputDir,
    model: { use: join(packages, "model-ujg/src/plugin.ts"), ...(extensions.length ? { extensions } : {}) },
    modalitySelectors: { keyboard: { use: join(packages, "modality-selectors/src/plugin.ts"), options: { preset: "keyboard-only" } } },
    executors: {
      web: {
        use: join(packages, "executor-playwright/src/plugin.ts"),
        options: {
          headless: true, assertionTimeoutMs: 1_500,
          ...(process.env.JOURNEY_MESH_CHROMIUM ? { launchOptions: { executablePath: process.env.JOURNEY_MESH_CHROMIUM } } : {})
        },
        client: { use: clientPlugin, options: { url: suite.url, ...(suite.openings ? { openings: suite.openings } : {}) } },
        ...(observers.length ? { observers } : {})
      }
    },
    tests: {
      [name]: {
        materialisation: materialisationFile,
        journeys: [{ id: "pages", source: strippedSource, select: suite.select, ...(suite.resolver ? { resolver: suite.resolver } : {}), ...(focus ? { checks: ["focus/restore"] } : {}), executor: "web" }],
        inputModes: [{ id: "keyboard-only", journeys: { pages: "keyboard" } }]
      }
    }
  }));
  // Publish the fixture's extracted Operability document as a signed generated materialisation so runSuite executes
  // the exact derived-only path without modifying normative UJG fixtures or dropping ShortcutStep assertions.
  const loaded = await loadSuiteConfig(configPath);
  const plugins = pluginLoader(loaded.path, loaded.env);
  const compiler = await loadSuiteModel(loaded, plugins, "materialise");
  const testConfig = loaded.config.tests[0]!;
  const open = await openTest(testConfig, loaded, plugins, compiler);
  const document = stringify({
    "@context": rawDoc["@context"], id: `urn:journey-mesh:materialisations:${encodeURIComponent(name)}`,
    type: "UJGDocument", nodes: materialisations
  }, { lineWidth: 0 });
  // The ways of the journey are the materializations of the transitions it takes that the document declares.
  const taken = new Set(open.steps.flatMap((step) => step.kind === "required-movement" ? [step.transition.id] : []));
  const ways = materialisations.flatMap((node) => /^(Fallback)?TransitionMaterialization$/.test(String(node.type)) && taken.has(String(node.materializationTransition)) ? [String(node.id)] : []);
  const { plan } = await compileTest(testConfig, compiler, loaded.path, loaded.env, { document, waysOf: () => ways });
  const operations = plan.operations.filter((op): op is TransitionPlanOperation => op.kind === "transition" && op.interaction.kind === "input").map((op) => {
    const way = op.interaction.kind === "input" ? op.interaction.materializations.find((m) => m.modality.id === keyboardInputModalityId) : undefined;
    return { operation: op.id, ...(way ? { canonical: way.id } : {}), fallbacks: [], expectedStart: "fixture", actualPosition: "fixture", result: { kind: "performed" as const } };
  });
  const mode = testConfig.inputModes[0]!;
  const record = newRecord({
    test: testConfig.id, fingerprints: await testFingerprints(open),
    policies: open.executors.map(({ name: exec, component }) => ({ executor: exec, ...component.materialisation!.inputs.policy })),
    path: pathOf(plan.operations),
    inputModes: [{ id: mode.id, fingerprints: inputModeFingerprints(loaded, open.fixtures.selectorRecipes, mode), operations }]
  });
  for (const write of publication(join(directory, materialisationFile), document, record)) await write();
  const runResult = await runSuite(configPath);
  const saved = await readRunRecord(outputDir);
  assert.equal(saved.ok, runResult.ok);
  return { runResult, saved };
}

test("end-to-end host runSuite with @journey-mesh/focus verifies restoring dialog passes and focus left on body fails", async () => {
  const runDialogSuite = async (name: string, html: string) => {
    const htmlPath = join(directory, `${name}.html`);
    await writeFile(htmlPath, html);
    return runHostSuite(name, { url: pathToFileURL(htmlPath).href, source: fixture("dialog.yamlld"), select: "urn:scenario:share", resolver: withSelect(dialogSelect).resolver, focus: true });
  };

  // Restoring dialog passes end to end.
  const restoring = await runDialogSuite("suite-restore-ok", dialogPage("shareDialog.showModal();", "shareDialog.close(); document.getElementById('share').focus();"));
  assert.equal(restoring.runResult.ok, true, JSON.stringify(restoring.runResult.tests[0]));
  assert.equal(restoring.saved.tests[0]!.observers[0]!.checks?.[0]?.status, "passed");

  // Focus left on document.body fails the check and test while execution passes.
  const bodyFocus = await runDialogSuite(
    "suite-restore-body",
    dialogPage("shareDialog.showModal();", "shareDialog.close(); document.activeElement?.blur?.();")
  );
  assert.equal(bodyFocus.runResult.tests[0]!.result.ok, true, "functional journey passes");
  assert.equal(bodyFocus.runResult.ok, false, "focus left on body must fail the test");
  assert.equal(bodyFocus.saved.tests[0]!.observers[0]!.checks?.[0]?.status, "failed");
  assert.match(bodyFocus.saved.tests[0]!.observers[0]!.checks?.[0]?.message ?? "", /no object has focus/);
});

test("OutgoingTransition in a host-managed suite: Checkout really navigates from catalog.html to checkout.html after one opening, and a link that stays fails at the destination", async () => {
  const page = (title: string, body: string) => `<title>${title}</title>\n<section role="region" aria-label="${title}"><h1>${title}</h1>${body}</section>`;
  await writeFile(join(directory, "checkout.html"), page("Checkout", "<p>Pay for your order</p>"));
  const runCatalog = async (name: string, href: string) => {
    const catalog = join(directory, `${name}.html`);
    const openings = join(directory, `${name}.openings`);
    await writeFile(catalog, page("Catalog", `<a href="${href}">Checkout</a>`));
    await writeFile(openings, "");
    const run = await runHostSuite(name, {
      url: pathToFileURL(catalog).href, source: fixture("outgoing-navigation.yamlld"), select: "urn:scenario:checkout", openings,
      observers: [{ use: join(packages, "observer-operability/src/plugin.ts"), options: { id: "operability" } }]
    });
    const operations = run.saved.tests[0]!.result.evidence.executions[0]!.operations;
    const operability = run.saved.tests[0]!.observers.find(isOperabilityOutput);
    assert.ok(operability, "the run record carries Operability evidence");
    return { ...run, operations, operability: operability.evidence, openings: (await readFile(openings, "utf8")).split("\n").filter(Boolean) };
  };

  const navigated = await runCatalog("outgoing-catalog", "checkout.html");
  assert.equal(navigated.runResult.ok, true, JSON.stringify(navigated.runResult.tests[0]));
  assert.deepEqual(navigated.openings, ["site.catalog"], "exactly one entry is opened, never the bound checkout entry");
  assert.deepEqual(navigated.operations.map((operation) => [operation.source?.references?.graphNodeId, operation.outcome.kind]), [
    ["urn:state:catalog-page", "passed"], ["urn:out:checkout", "passed"], ["urn:state:checkout-page", "passed"]
  ]);
  // Operability evidence: the source-specific keyboard materialization ran its declared MoveStep, then its ActivationStep.
  const checkout = navigated.operations[1]!.operationId;
  assert.deepEqual(navigated.operability.decisions.map((d) => [d.operationId, d.modalityId, d.materializationId]), [[checkout, "observability:keyboard", "urn:material:checkout"]]);
  const declaredInput = [
    [checkout, "move", "Tab", "completed", "urn:material:checkout", "urn:material:checkout:tab"],
    [checkout, "activate", "Enter", "completed", "urn:material:checkout", "urn:material:checkout:activate"]
  ];
  const actions = (run: typeof navigated) => run.operability.actions.map((a) => [a.operationId, a.command, a.gesture, a.status, a.materializationId, a.stepId]);
  assert.deepEqual(actions(navigated), declaredInput);

  const stayed = await runCatalog("outgoing-catalog-broken", "#");
  assert.equal(stayed.runResult.ok, false);
  assert.deepEqual(stayed.openings, ["site.catalog"]);
  assert.deepEqual(actions(stayed), declaredInput, "the declared input completes; only the destination check fails");
  assert.equal(stayed.operations.find((operation) => operation.outcome.kind === "failed")?.source?.references?.graphNodeId, "urn:state:checkout-page");
});

test("focus inside target control, shadow DOM, and aria-activedescendant pass consistently with focusedObject", async () => {
  // 1a. Retained keydown-only custom widget (no click): functional execution still succeeds,
  // while activation evidence fails closed as unknown because synchronous keydown focus movement
  // without a confirming click cannot be distinguished from a focus redirect before keyup.
  const insideKeydown = await runCheckedBrowser("focus-inside-keydown", dialogChecked, shareDialogHtml(
    "Inside Keydown",
    `<div role="button" tabindex="0" id="share">Share <span tabindex="0" id="inner">options</span></div>`,
    `document.getElementById("share").addEventListener("keydown", (e) => { if (e.key === " ") { e.preventDefault(); shareDialog.showModal(); } });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("inner").focus(); });`
  ));
  assertCheckFailed(insideKeydown, /keyboard activation target changed before keyup/, "focus-inside-keydown (Stage 6a functional execution must remain unchanged)");

  // 1b. WAI-ARIA Space-on-keyup custom widget: focus returns to a focusable descendant inside the activated control.
  const insideKeyup = await runCheckedBrowser("focus-inside-keyup", dialogChecked, shareDialogHtml(
    "Inside Keyup",
    `<div role="button" tabindex="0" id="share">Share <span tabindex="0" id="inner">options</span></div>`,
    `const share = document.getElementById("share");
share.addEventListener("keydown", (e) => { if (e.key === " ") e.preventDefault(); });
share.addEventListener("keyup", (e) => { if (e.key === " ") shareDialog.showModal(); });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("inner").focus(); });`
  ));
  assert.equal(insideKeyup.ok, true, JSON.stringify(insideKeyup.check));

  // 2. Shadow DOM invoking control.
  const shadow = await runCheckedBrowser("focus-shadow", dialogChecked, shareDialogHtml(
    "Shadow",
    `<share-host id="host"></share-host>`,
    `const root = document.getElementById("host").attachShadow({ mode: "open" });
const btn = document.createElement("button");
btn.textContent = "Share";
root.appendChild(btn);
btn.addEventListener("click", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); btn.focus(); });`
  ));
  assert.equal(shadow.ok, true, JSON.stringify(shadow.check));

  // 3a. Retained keydown-only aria-activedescendant widget (no click): functional execution succeeds,
  // check evidence conservatively reports unknown.
  const activeDescKeydown = await runCheckedBrowser("focus-activedesc-keydown", dialogChecked, shareDialogHtml(
    "ActiveDesc Keydown",
    `<div id="combo" tabindex="0" aria-activedescendant="opt-share"><span role="button" id="opt-share">Share</span></div>`,
    `document.getElementById("combo").addEventListener("keydown", (e) => { if (e.key === " ") { e.preventDefault(); shareDialog.showModal(); } });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("combo").focus(); });`
  ));
  assertCheckFailed(activeDescKeydown, /keyboard activation target changed before keyup/, "focus-activedesc-keydown (Stage 6a functional execution must remain unchanged)");

  // 3b. WAI-ARIA keyup aria-activedescendant widget: DOM event receiver (#combo) stays distinct from
  // accessibility-focused object (#opt-share) and verifies cleanly.
  const activeDescKeyup = await runCheckedBrowser("focus-activedesc-keyup", dialogChecked, shareDialogHtml(
    "ActiveDesc Keyup",
    `<div id="combo" tabindex="0" aria-activedescendant="opt-share"><span role="button" id="opt-share">Share</span></div>`,
    `const combo = document.getElementById("combo");
combo.addEventListener("keydown", (e) => { if (e.key === " ") e.preventDefault(); });
combo.addEventListener("keyup", (e) => { if (e.key === " ") shareDialog.showModal(); });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); combo.focus(); });`
  ));
  assert.equal(activeDescKeyup.ok, true, JSON.stringify(activeDescKeyup.check));
});

test("identity: two elements match the locator (right passes, wrong fails) and re-rendered control fails with reason", async () => {
  const twoButtonsHtml = (focusId: string) => shareDialogHtml(
    "Two",
    `<button id="share-1">Share</button><button id="share-2" hidden>Share</button>`,
    `document.getElementById("share-1").addEventListener("click", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => {
  shareDialog.close();
  document.getElementById("share-2").hidden = false;
  document.getElementById(${JSON.stringify(focusId)}).focus();
});`
  );

  const right = await runCheckedBrowser("two-right", dialogChecked, twoButtonsHtml("share-1"));
  assert.equal(right.ok, true, JSON.stringify(right.check));

  const wrong = await runCheckedBrowser("two-wrong", dialogChecked, twoButtonsHtml("share-2"));
  assertCheckFailed(wrong, /Focus did not return to the control/, "two-wrong");

  // Re-rendered control in the exact same DOM position with focus on the replacement clone fails as detached/unknown.
  const rerendered = await runCheckedBrowser("rerendered", dialogChecked, shareDialogHtml(
    "Rerender",
    `<button id="share">Share</button>`,
    `document.getElementById("share").addEventListener("click", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => {
  shareDialog.close();
  const original = document.getElementById("share");
  const clone = original.cloneNode(true);
  original.replaceWith(clone);
  clone.focus();
});`
  ));
  assertCheckFailed(rerendered, /no longer in the document/, "rerendered");
});

test("pointer activation captures ancestor control of clicked span, while unrelated overlay hit fails closed (F1)", async () => {
  // Clicking inner <span> inside <button id="share"> captures <button id="share">.
  const nestedSpan = await runCheckedBrowser("pointer-span", pointerDialogPlan(false), shareDialogHtml(
    "Pointer",
    `<button id="share"><span id="lbl">Share</span></button>`,
    `document.getElementById("share").addEventListener("click", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("share").focus(); });`
  ));
  assert.equal(nestedSpan.ok, true, JSON.stringify(nestedSpan.check));

  // Pointer presses an unrelated element (#other) while the transition's activation control is #share:
  // even when close focuses #other, the unrelated hit must fail closed as unknown (never accepted as valid evidence).
  const unrelatedHit = await runCheckedBrowser("pointer-unrelated", pointerDialogPlan(true), shareDialogHtml(
    "Unrelated",
    `<button id="share">Share</button><button id="other">Other</button>`,
    `document.getElementById("other").addEventListener("click", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("other").focus(); });`
  ));
  assertCheckFailed(unrelatedHit, /did not hit the transition's activation control/, "pointer-unrelated");
});

test("shortcut, multiple activation steps, and destroyed execution context fail closed with explicit reasons (F1)", async () => {
  // 1. ShortcutStep performed the invoking transition.
  const shortcutPlan = structuredClone(dialogChecked) as JourneyPlan;
  const shortcutInvoke = shortcutPlan.operations[1] as TransitionPlanOperation;
  if (shortcutInvoke.interaction.kind !== "input") throw new Error("Expected input interaction");
  (shortcutInvoke.interaction.materializations[0] as unknown as { steps: unknown[] }).steps = [{
    id: "urn:step:shortcut-share", kind: "shortcut",
    extensions: { [playwrightShortcutExtension]: { keys: "Control+Shift+S" } }
  }];
  const shortcutRun = await runCheckedBrowser("shortcut-open", shortcutPlan, shareDialogHtml(
    "Shortcut",
    `<button id="share">Share</button>`,
    `window.addEventListener("keydown", (e) => { if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "s") shareDialog.showModal(); });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("share").focus(); });`
  ));
  assertCheckFailed(shortcutRun, /performed by a shortcut/, "shortcut-open");

  // 2. Multiple ActivationSteps in one materialization fail closed as ambiguous.
  const multiActPlan = structuredClone(dialogChecked) as JourneyPlan;
  const multiInvoke = multiActPlan.operations[1] as TransitionPlanOperation;
  if (multiInvoke.interaction.kind !== "input") throw new Error("Expected input interaction");
  const origSteps = multiInvoke.interaction.materializations[0]!.steps;
  (multiInvoke.interaction.materializations[0] as unknown as { steps: unknown[] }).steps = [origSteps[0]!, origSteps[1]!, { ...origSteps[1]!, id: "urn:step:act-second" }];
  const multiActRun = await runCheckedBrowser("multi-activation", multiActPlan, shareDialogHtml(
    "Multi",
    `<button id="share">Share</button>`,
    `let clicks = 0;
document.getElementById("share").addEventListener("click", () => { if (++clicks === 2) shareDialog.showModal(); });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("share").focus(); });`
  ));
  assertCheckFailed(multiActRun, /multiple activation steps; activation target is ambiguous/, "multi-activation");

  // 3. Full page navigation destroys the original execution context between activation and check.
  const afterNavFile = join(directory, "nav-after.html");
  await writeFile(afterNavFile, `<title>After Nav</title>
<section role="region" aria-label="Share page"><button id="share">Share</button></section>
<script>document.getElementById("share").focus();</script>`);
  const navRun = await runCheckedBrowser("nav-destroyed", dialogChecked, shareDialogHtml(
    "Before Nav",
    `<button id="share">Share</button>`,
    `document.getElementById("share").addEventListener("click", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => { location.href = ${JSON.stringify(pathToFileURL(afterNavFile).href)}; });`
  ));
  assertCheckFailed(navRun, /execution context.*destroyed/, "nav-destroyed");
  assert.equal(navRun.result.resourceDisposition.kind, "released");
});

test("interaction sequence changes before keyup, mouseup, or click fail closed without false passes (B1)", async () => {
  const enterKeyboard: PlaywrightKeyboard = { ...defaultPlaywrightKeyboard, activation: "Enter" };
  const unlocatedKbPlan = (tabCount: number): JourneyPlan => {
    const cloned = structuredClone(dialogChecked) as JourneyPlan;
    const invoke = cloned.operations[1] as TransitionPlanOperation;
    if (invoke.interaction.kind !== "input") throw new Error("Expected input interaction");
    const [moveStep, actStep] = invoke.interaction.materializations[0]!.steps;
    const moves = Array.from({ length: tabCount }, (_, index) => ({
      id: `${moveStep!.id}-${index}`, kind: "move" as const, moveKind: moveStep!.moveKind
    }));
    (invoke.interaction.materializations[0] as unknown as { steps: unknown[] }).steps = [...moves, { id: actStep!.id, kind: "activation" as const }];
    return cloned;
  };

  // 1. Native <button> + Enter: click confirms #share before keyup lands inside the modal dialog -> passes.
  const enterNative = await runCheckedBrowser("b1-enter-native", dialogChecked, shareDialogHtml(
    "Enter Native",
    `<button id="share">Share</button>`,
    `document.getElementById("share").addEventListener("click", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("share").focus(); });`
  ), { keyboard: enterKeyboard });
  assert.equal(enterNative.ok, true, `b1-enter-native: ${JSON.stringify(enterNative.check)}`);

  // 2–9. Sequence redirects, target shifts, and DOM reparenting into the control fail closed without false passes.
  const overlayStyle = "position:relative;width:120px;height:40px";
  const failClosedCases: readonly Readonly<{
    name: string;
    plan: JourneyPlan;
    html: string;
    keyboard?: PlaywrightKeyboard;
    expected: RegExp;
  }>[] = [
    {
      // 2. Keyboard Space: keydown moves focus to #other which opens dialog on keyup; close restores #share.
      name: "b1-kb-keyup-shift",
      plan: dialogChecked,
      html: shareDialogHtml(
        "KB Keyup Shift",
        `<button id="share">Share</button><button id="other">Other</button>`,
        `document.getElementById("share").addEventListener("keydown", (e) => { e.preventDefault(); document.getElementById("other").focus(); });
document.getElementById("other").addEventListener("keyup", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("share").focus(); });`
      ),
      expected: /keyboard activation target changed before keyup/
    },
    {
      // 3. aria-activedescendant switches from opt-share to opt-other between keydown and keyup on same #combo.
      name: "b1-activedesc-shift",
      plan: dialogChecked,
      html: shareDialogHtml(
        "ActiveDesc Shift",
        `<div id="combo" tabindex="0" aria-activedescendant="opt-share"><span role="button" id="opt-share">Share</span><span role="button" id="opt-other">Other</span></div>`,
        `const combo = document.getElementById("combo");
combo.addEventListener("keydown", (e) => { if (e.key === " ") { e.preventDefault(); combo.setAttribute("aria-activedescendant", "opt-other"); } });
combo.addEventListener("keyup", (e) => { if (e.key === " ") shareDialog.showModal(); });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); combo.setAttribute("aria-activedescendant", "opt-share"); combo.focus(); });`
      ),
      expected: /keyboard activation target changed before keyup/
    },
    {
      // 4. Keyboard Enter: keydown moves focus to #other (no preventDefault), native click fires on #share (no handler), then #other opens dialog on keyup.
      name: "b1-enter-focus-shift",
      plan: dialogChecked,
      keyboard: enterKeyboard,
      html: shareDialogHtml(
        "Enter Focus Shift",
        `<button id="share">Share</button><button id="other">Other</button>`,
        `document.getElementById("share").addEventListener("keydown", () => { document.getElementById("other").focus(); });
document.getElementById("other").addEventListener("keyup", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("share").focus(); });`
      ),
      expected: /keyboard activation target changed (before|during) click/
    },
    {
      // 5. Keyboard click redirect: keyup on #share triggers other.click() which opens dialog; close restores #share.
      name: "b1-kb-click-redirect",
      plan: dialogChecked,
      html: shareDialogHtml(
        "KB Click Redirect",
        `<div role="button" tabindex="0" id="share">Share</div><button id="other">Other</button>`,
        `const share = document.getElementById("share");
share.addEventListener("keydown", (e) => { if (e.key === " ") e.preventDefault(); });
share.addEventListener("keyup", (e) => { if (e.key === " ") document.getElementById("other").click(); });
document.getElementById("other").addEventListener("click", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); share.focus(); });`
      ),
      expected: /keyboard activation target changed during click/
    },
    {
      // 6. Pointer mousedown hits #share, layout moves unrelated #other under pointer before mouseup.
      name: "b1-ptr-mouseup-other",
      plan: pointerDialogPlan(),
      html: shareDialogHtml(
        "Ptr MouseUp Other",
        `<button id="share" style="position:absolute;inset:0">Share</button><button id="other" hidden style="position:absolute;inset:0;z-index:2">Other</button>`,
        `const other = document.getElementById("other");
document.getElementById("share").addEventListener("mousedown", () => { other.hidden = false; });
other.addEventListener("mouseup", () => { other.hidden = true; shareDialog.showModal(); });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("share").focus(); });`,
        overlayStyle
      ),
      expected: /pointer activation target changed between mousedown and mouseup/
    },
    {
      // 7. Pointer mousedown hits #share-1, layout shifts a second matching candidate #share-2 under pointer before mouseup.
      name: "b1-ptr-mouseup-second",
      plan: pointerDialogPlan(),
      html: shareDialogHtml(
        "Ptr MouseUp Second",
        `<button id="share-1" style="position:absolute;inset:0">Share</button><button id="share-2" hidden style="position:absolute;inset:0;z-index:2">Share</button>`,
        `const share2 = document.getElementById("share-2");
document.getElementById("share-1").addEventListener("mousedown", () => { share2.hidden = false; });
share2.addEventListener("mouseup", () => { share2.hidden = true; shareDialog.showModal(); });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("share-1").focus(); });`,
        overlayStyle
      ),
      expected: /pointer activation target changed between mousedown and mouseup/
    },
    {
      // 8. Pointer mousedown and mouseup hit #share, mouseup redirects via other.click().
      name: "b1-ptr-click-redirect",
      plan: pointerDialogPlan(),
      html: shareDialogHtml(
        "Ptr Click Redirect",
        `<button id="share">Share</button><button id="other">Other</button>`,
        `document.getElementById("share").addEventListener("mouseup", () => { document.getElementById("other").click(); });
document.getElementById("other").addEventListener("click", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("share").focus(); });`
      ),
      expected: /pointer activation target changed during click/
    },
    {
      // 9. DOM reparenting INTO the activation control during keydown cannot retrospectively forge evidence.
      name: "b1-reparent-into",
      plan: unlocatedKbPlan(1),
      html: shareDialogHtml(
        "Reparent Into",
        `<span tabindex="0" id="outsider">Outside</span><div role="button" tabindex="0" id="share">Share</div>`,
        `const outsider = document.getElementById("outsider");
const share = document.getElementById("share");
outsider.addEventListener("keydown", (e) => { if (e.key === "Enter") { share.appendChild(outsider); outsider.focus(); } });
outsider.addEventListener("keyup", (e) => { if (e.key === "Enter") shareDialog.showModal(); });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); share.focus(); });`
      ),
      expected: /focused element at keyboard activation did not match/
    }
  ];
  for (const scenario of failClosedCases) {
    const outcome = await runCheckedBrowser(
      scenario.name,
      scenario.plan,
      scenario.html,
      scenario.keyboard ? { keyboard: scenario.keyboard } : {}
    );
    assertCheckFailed(outcome, scenario.expected, scenario.name);
  }

  // 10. DOM reparenting a focused descendant OUT OF the activation control during keyup cannot erase event-time evidence.
  const reparentedOutOfControl = await runCheckedBrowser("b1-reparent-out", unlocatedKbPlan(2), shareDialogHtml(
    "Reparent Out",
    `<div role="button" tabindex="0" id="share">Share <span tabindex="0" id="inner">options</span></div><div id="outside"></div>`,
    `const inner = document.getElementById("inner");
const share = document.getElementById("share");
const outside = document.getElementById("outside");
inner.addEventListener("keydown", (e) => { if (e.key === "Enter") e.preventDefault(); });
inner.addEventListener("keyup", (e) => { if (e.key === "Enter") { outside.appendChild(inner); shareDialog.showModal(); } });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); share.focus(); });`
  ));
  assert.equal(reparentedOutOfControl.result.ok, true, `b1-reparent-out: ${JSON.stringify(reparentedOutOfControl.result.errors)}`);
  assert.equal(reparentedOutOfControl.ok, true, `b1-reparent-out: ${JSON.stringify(reparentedOutOfControl.check)}`);
});

test("real Chromium login page verifies successful and expected-failure outcomes over the same Sign in button, failing on opposite outcomes", async () => {
  const loginBase = "https://example.com/ujg/scenario/login#";
  const successPlan = await compileFixture(fixture("example-05.yamlld"), `${loginBase}successful-login`);
  const failurePlan = await compileFixture(fixture("example-05.yamlld"), `${loginBase}failed-login`);

  const loginHtml = (outcome: "authenticated" | "error") => `<title>Login</title>
<section role="region" aria-label="Enter credentials" id="creds"><button id="signin">Sign in</button></section>
<section role="region" aria-label="Logged in" id="ok" hidden><p>Welcome</p></section>
<section role="region" aria-label="Invalid credentials" id="err" hidden><p>Try again</p></section>
<script>
document.getElementById("signin").addEventListener("click", () => {
  creds.hidden = true;
  ${outcome === "authenticated" ? "ok.hidden = false;" : "err.hidden = false;"}
});
</script>`;

  const okSuccess = await run("login-success-ok", successPlan, loginHtml("authenticated"));
  assert.equal(okSuccess.result.ok, true, JSON.stringify(okSuccess.result.errors));
  const badSuccess = await run("login-success-opposite", successPlan, loginHtml("error"));
  assert.equal(badSuccess.result.ok, false);
  assert.equal(failedAt(badSuccess.result), `${loginBase}authenticated`);

  const okFailure = await run("login-failure-ok", failurePlan, loginHtml("error"));
  assert.equal(okFailure.result.ok, true, JSON.stringify(okFailure.result.errors));
  const badFailure = await run("login-failure-opposite", failurePlan, loginHtml("authenticated"));
  assert.equal(badFailure.result.ok, false);
  assert.equal(failedAt(badFailure.result), `${loginBase}login-error`);
});

test("real Chromium guarded invocation-return Scenario verifies restored focus passes and wrong focus fails with Stage 6b focus/restore", async () => {
  const { readFile } = await import("node:fs/promises");
  const { readUjgText } = await import("../../model-ujg/src/text.js");
  const raw = readUjgText(await readFile(fixture("dialog.yamlld"), "utf8")) as Record<string, unknown> & { nodes: Record<string, unknown>[] };
  raw["@context"] = [...(raw["@context"] as string[]), "https://ujg.specs.openuji.org/ed/ns/condition.context.jsonld"];
  const dialogJourney = raw.nodes.find((node) => node.id === "urn:journey:dialog")!;
  (dialogJourney.exits as Record<string, unknown>[]).push({ id: "urn:exit:dialog-cancelled", type: "JourneyExit" });
  dialogJourney.transitions = [
    { id: "urn:t:close", type: "Transition", from: "urn:state:dialog", to: "urn:exit:dialog-closed", command: "urn:command:close", condition: "urn:cond:confirm-close" },
    { id: "urn:t:cancel", type: "Transition", from: "urn:state:dialog", to: "urn:exit:dialog-cancelled", command: "urn:command:close", condition: "urn:cond:cancel-close" }
  ];
  raw.nodes.push(
    { id: "urn:cond:confirm-close", type: "Condition" },
    { id: "urn:cond:cancel-close", type: "Condition" },
    { id: "urn:set:dialog-close", type: "ConditionalTransitionSet", conditionTransitions: ["urn:t:close", "urn:t:cancel"] }
  );
  raw.nodes.find((node) => node.id === "urn:step:share")!.conditions = ["urn:cond:confirm-close"];
  const guardedDialogPath = join(directory, "guarded-dialog.yamlld");
  await writeFile(guardedDialogPath, stringify(raw));

  const guardedChecked = await compileFixture(guardedDialogPath, "urn:scenario:share", { ...withSelect(dialogSelect), checks: ["focus/restore"] });
  assert.equal(guardedChecked.checks?.length, 1);
  assert.equal(guardedChecked.checks![0]!.source?.references?.guardCondition, "urn:cond:confirm-close");
  assert.equal(guardedChecked.checks![0]!.source?.references?.eligibilityBasis, "intended");

  const passRun = await runCheckedBrowser(
    "guarded-dialog-focus-pass",
    guardedChecked,
    dialogPage("shareDialog.showModal();", "shareDialog.close(); document.getElementById('share').focus();")
  );
  assert.equal(passRun.result.ok, true, JSON.stringify(passRun.result.errors));
  assert.equal(passRun.ok, true, JSON.stringify(passRun.check));
  assert.equal(passRun.check?.status, "passed");

  const failRun = await runCheckedBrowser(
    "guarded-dialog-focus-fail",
    guardedChecked,
    dialogPage("shareDialog.showModal();", "shareDialog.close(); document.activeElement?.blur?.();")
  );
  assertCheckFailed(failRun, /no object has focus/, "guarded-dialog-focus-fail");
});

/** Each check's status in plan order; a check the observer never reported has none. */
const checkStatuses = (plan: JourneyPlan, output: Awaited<ReturnType<typeof runChecked>>["output"]) =>
  (plan.checks ?? []).map((check) => output.checks?.find((item) => item.checkId === check.id)?.status);

/**
 * The dialogs.yamlld application. Each dialog focuses its first control when it opens; the Share dialog returns focus to
 * Share, and the Settings dialog's Done does what `settingsDone` says after closing it.
 */
const dialogsPage = (settingsDone: string) => `<title>Dialogs</title>
<section role="region" aria-label="Page" id="page"><button id="share">Share</button> <button id="open-details">Details</button></section>
<section role="region" aria-label="Details" id="details" hidden><button id="settings">Settings</button></section>
<dialog aria-labelledby="share-title" id="share-dialog"><h2 id="share-title">Share dialog</h2>
<div id="share-main"><button id="close" autofocus>Close</button> <button id="save">Save</button> <button id="advanced">Advanced</button></div>
<div id="share-more" hidden><button id="discard">Discard</button> <button id="back">Back</button></div></dialog>
<dialog aria-label="Settings dialog" id="settings-dialog"><button id="done" autofocus>Done</button></dialog>
<script>
const $ = (id) => document.getElementById(id);
const on = (id, handler) => $(id).addEventListener("click", handler);
const shareView = (advanced) => { $("share-title").textContent = advanced ? "Advanced sharing" : "Share dialog"; $("share-main").hidden = advanced; $("share-more").hidden = !advanced; };
const closeShare = () => { $("share-dialog").close(); $("share").focus(); };
on("share", () => { shareView(false); $("share-dialog").showModal(); });
on("open-details", () => { $("page").hidden = true; $("details").hidden = false; });
on("settings", () => $("settings-dialog").showModal());
on("close", closeShare);
on("save", closeShare);
on("discard", closeShare);
on("advanced", () => { shareView(true); $("discard").focus(); });
on("back", () => { shareView(false); $("close").focus(); });
on("done", () => { $("settings-dialog").close(); ${settingsDone} });
</script>`;

test("focus/invocations in Chromium: a Settings dialog that drops focus fails its check while every Share return still runs and passes", async () => {
  assert.deepEqual(dialogsChecked.source?.references?.proposals, [
    "urn:inv:settings -> urn:t:settings-done", "urn:inv:share -> urn:t:share-close", "urn:inv:share -> urn:t:share-discard", "urn:inv:share -> urn:t:share-save"
  ]);
  const restoring = await runCheckedBrowser("invocations-restoring", dialogsChecked, dialogsPage(`$("settings").focus();`));
  assert.equal(restoring.ok, true, JSON.stringify([restoring.result.errors, restoring.output.checks]));
  assert.deepEqual(checkStatuses(dialogsChecked, restoring.output), ["passed", "passed", "passed", "passed"]);

  const dropping = await runCheckedBrowser("invocations-settings-drops-focus", dialogsChecked, dialogsPage("document.activeElement?.blur?.();"));
  assert.equal(dropping.result.ok, true, JSON.stringify(dropping.result.errors));
  assert.equal(dropping.ok, false);
  assert.deepEqual(checkStatuses(dialogsChecked, dropping.output), ["failed", "passed", "passed", "passed"]);
});

test("focus/invocations in Chromium: a Settings Done that navigates away fails the path at Details, and no later check claims to have run", async () => {
  const leaving = await runCheckedBrowser("invocations-settings-leaves", dialogsChecked, dialogsPage(`location.replace("about:blank");`));
  assert.equal(leaving.result.ok, false);
  assert.equal(leaving.ok, false);
  assert.equal(failedAt(leaving.result), "urn:state:details");
  const operations = leaving.result.evidence.executions[0]!.operations;
  assert.equal(operations.at(-1)!.outcome.kind, "failed");
  assert.ok(operations.every((operation) => operation.source?.references?.proposal === "urn:inv:settings -> urn:t:settings-done"));
  assert.deepEqual(checkStatuses(dialogsChecked, leaving.output), [undefined, undefined, undefined, undefined]);
});

test("guarded returns in Chromium: each declared Effect is verified, and the alternative the application did not take fails at its Effect with no focus result", async (t) => {
  // The application is prepared so that Done applies the settings; it reports the Artifact it produced, synchronously.
  const page = `<title>Settings</title>
<section role="region" aria-label="Page"><button id="settings">Settings</button></section>
<dialog aria-label="Settings dialog" id="settings-dialog"><button id="done" autofocus>Done</button></dialog>
<script>
const $ = (id) => document.getElementById(id);
$("settings").addEventListener("click", () => $("settings-dialog").showModal());
$("done").addEventListener("click", () => {
  const report = new XMLHttpRequest();
  report.open("POST", "/report", false);
  report.send("Settings applied");
  $("settings-dialog").close();
  $("settings").focus();
});
</script>`;
  // The page is served without a media type; Chromium sniffs it from its markup.
  const reports: string[] = [];
  const server = createServer((request, response) => {
    if (request.method !== "POST") return void response.end(page);
    let body = "";
    request.setEncoding("utf8").on("data", (chunk: string) => { body += chunk; }).on("end", () => { reports.push(body); response.end(); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  // Read-only: each Effect is checked against the report of the Done it follows.
  const verified: string[] = [];
  const environment: JourneyEnvironment = {
    verifyEffect({ effect }) {
      const expected = effect.produced.map((artifact) => artifact.name).join(", ");
      const reported = reports[verified.length];
      verified.push(effect.id);
      if (reported !== expected) throw new Error(`Effect ${effect.id} expected "${expected}", the application reported "${reported ?? "nothing"}"`);
    }
  };
  const run = await runChecked("guarded-returns", guardedChecked, `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, { environment });
  assert.deepEqual(guardedChecked.source?.references?.proposals, ["urn:inv:settings -> urn:t:settings-apply", "urn:inv:settings -> urn:t:settings-reject"]);
  assert.deepEqual(reports, ["Settings applied", "Settings applied"]);
  assert.deepEqual(verified, ["urn:effect:apply", "urn:effect:reject"]);
  assert.equal(run.result.ok, false);
  assert.equal(failedAt(run.result), "urn:t:settings-reject");
  const outcome = run.result.executions[0]!.outcome;
  assert.match(outcome.kind === "failed" ? outcome.error.message : "", /urn:effect:reject expected "Settings rejected", the application reported "Settings applied"/);
  assert.deepEqual(checkStatuses(guardedChecked, run.output), ["passed", undefined]);
  assert.equal(run.ok, false);
});

const adjacentPagesHtml = (switchOnFocusB = true) => `<title>Checkout</title>
<style>
  main { display: flex; gap: 16px; }
  section { flex: 1; min-height: 80px; border: 1px solid #999; padding: 12px; }
</style>
<main>
  <section id="page-a" role="region" aria-label="Order summary" tabindex="0">
    <div id="content-a">
      <h2>Order summary</h2>
      <p>2 items &mdash; Total: $48.00</p>
    </div>
  </section>
  <section id="page-b" role="region" aria-label="Delivery information" tabindex="0">
    <div id="content-b" hidden>
      <h2>Delivery information</h2>
      <p>Standard shipping to 14 River Lane</p>
    </div>
  </section>
</main>
<script>
  const pageA = document.getElementById("page-a");
  const pageB = document.getElementById("page-b");
  const contentA = document.getElementById("content-a");
  const contentB = document.getElementById("content-b");
  const show = (which) => { contentA.hidden = which !== "a"; contentB.hidden = which !== "b"; };
  pageA.addEventListener("focus", () => { show("a"); });
  pageB.addEventListener("focus", () => { ${switchOnFocusB ? 'show("b");' : ""} });
  pageA.focus();
</script>`;

/** Direct-runner Chromium acceptance (runJourney + Playwright + keyboardOnlyModalitySelector, not host-managed runSuite). */
async function runAdjacent(name: string, plan: JourneyPlan, html: string) {
  const file = join(directory, `${name}.html`);
  await writeFile(file, html);
  const opened: string[] = [];
  const ready: Record<string, unknown>[] = [];
  const operability = operabilityObserver({ id: "operability" });
  const client = Object.freeze({
    name: "local-page",
    resolveEntry(operation: Parameters<typeof entryOpeningOf>[0]) {
      opened.push(entryOpeningOf(operation)!.entryBinding.value);
      return Object.freeze({ kind: "url" as const, url: pathToFileURL(file).href });
    },
    resolveTransitionValue: () => undefined
  });
  const result = await runJourney({
    runId: name,
    plan,
    inputModes: [keyboardOnlyModalitySelector()],
    executor: playwrightExecutor({
      client,
      browser,
      assertionTimeoutMs: 1_500,
      executionObservers: [
        operability,
        {
          name: "ready-probe",
          observeOperation(observation) {
            if (observation.stage === "transition-ready") ready.push(observation as unknown as Record<string, unknown>);
          }
        }
      ]
    })
  });
  return { result, opened, ready, evidence: operability.output(result).evidence };
}

test("AdjacentTransition in Chromium: movement-only forward crossing opens once, records only move actions, and independently verifies destination State", async () => {
  const { result, opened, ready, evidence } = await runAdjacent("adjacent-forward", adjacentPages, adjacentPagesHtml());
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(opened, ["site.checkout-pages"]);
  assert.equal(ready.length, 1);
  assert.equal("locator" in ready[0]!, false, "commandless AdjacentTransition has no Command locator");
  assert.deepEqual(evidence.decisions.map((d) => [d.modalityId, d.materializationId, d.inputModalityProfileId]), [
    ["observability:keyboard", "urn:material:summary-to-delivery:keyboard", undefined]
  ]);
  assert.deepEqual(evidence.actions.map((a) => [a.command, a.gesture, a.status, a.materializationId, a.stepId]), [
    ["move", "Tab", "completed", "urn:material:summary-to-delivery:keyboard", "urn:step:summary-to-delivery:1"]
  ]);
});

test("AdjacentTransition in Chromium: deliberate A -> B -> A round-trip runs forward and backward movement-only materializations with one initial opening", async () => {
  const { result, opened, evidence } = await runAdjacent("adjacent-round-trip", adjacentRoundTrip, adjacentPagesHtml());
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(opened, ["site.checkout-pages"]);
  assert.deepEqual(evidence.actions.map((a) => [a.command, a.gesture, a.status, a.materializationId]), [
    ["move", "Tab", "completed", "urn:material:summary-to-delivery:keyboard"],
    ["move", "Shift+Tab", "completed", "urn:material:delivery-to-summary:keyboard"]
  ]);
});

test("AdjacentTransition in Chromium negative fixture: focus movement completes successfully before failing independent destination State verification", async () => {
  const { result, opened, evidence } = await runAdjacent(
    "adjacent-no-experience-change",
    adjacentPages,
    adjacentPagesHtml(false)
  );
  assert.equal(result.ok, false);
  assert.deepEqual(opened, ["site.checkout-pages"]);
  const executionOps = result.evidence.executions[0]!.operations;
  const crossingOp = executionOps.find((op) => op.source?.references?.graphNodeId === "urn:adjacent:summary-delivery");
  assert.equal(crossingOp?.outcome.kind, "passed", "physical focus movement must complete before destination verification");
  assert.deepEqual(evidence.actions.map((a) => [a.command, a.gesture, a.status, a.materializationId]), [
    ["move", "Tab", "completed", "urn:material:summary-to-delivery:keyboard"]
  ]);
  assert.equal(failedAt(result), "urn:state:delivery-info");
});

type AccountDefects = Readonly<{ onKeydown?: string; onClose?: string; signOut?: string; onConfirmKeydown?: string; onConfirmClose?: string; signOutAll?: string }>;

/** What signing out shows from the open Settings dialog. */
const showSignedOut = `$("settings").close(); $("account").hidden = true; $("guest").hidden = false; $("guest").focus();`;

/**
 * The account-settings.yamlld application. The native modal dialog dismisses on Escape by itself and returns focus to
 * its opener, also when Settings opens a Confirmation over itself; each defect changes what one interaction does.
 */
const accountPage = ({
  onKeydown = "", onClose = "", signOut = showSignedOut,
  onConfirmKeydown = "", onConfirmClose = "", signOutAll = `$("confirm").close(); ${showSignedOut}`
}: AccountDefects) => `<title>Account</title>
<section role="region" aria-label="Account" id="account"><button id="open" aria-haspopup="dialog" aria-expanded="false">Open settings</button></section>
<section role="region" aria-label="Signed out" id="guest" tabindex="-1" hidden><button id="help">Sign-in help</button></section>
<section role="region" aria-label="Sign-in help" id="help-page" hidden><p>Reset your password</p></section>
<dialog aria-label="Settings" id="settings" aria-keyshortcuts="Escape"><button id="save" autofocus>Save</button> <button id="cancel">Cancel</button> <button id="sign-out">Sign out</button> <button id="delete" aria-haspopup="dialog" aria-expanded="false">Delete data</button></dialog>
<dialog aria-label="Confirmation" id="confirm" aria-keyshortcuts="Escape"><button id="keep" autofocus>Keep</button> <button id="log-off">Log off everywhere</button></dialog>
<script>
const $ = (id) => document.getElementById(id);
$("open").addEventListener("click", () => { $("settings").showModal(); $("open").setAttribute("aria-expanded", "true"); });
$("settings").addEventListener("keydown", (event) => { ${onKeydown} });
$("settings").addEventListener("close", () => { $("open").setAttribute("aria-expanded", "false"); ${onClose} });
$("save").addEventListener("click", () => $("settings").close());
$("cancel").addEventListener("click", () => $("settings").close());
$("sign-out").addEventListener("click", () => { ${signOut} });
$("delete").addEventListener("click", () => { $("confirm").showModal(); $("delete").setAttribute("aria-expanded", "true"); });
$("confirm").addEventListener("keydown", (event) => { ${onConfirmKeydown} });
$("confirm").addEventListener("close", () => { $("delete").setAttribute("aria-expanded", "false"); ${onConfirmClose} });
$("keep").addEventListener("click", () => $("confirm").close());
$("log-off").addEventListener("click", () => { ${signOutAll} });
$("help").addEventListener("click", () => { $("guest").hidden = true; $("help-page").hidden = false; });
</script>`;

/** A variant of account-settings.yamlld (or another `base` fixture), written beside the pages: `edit` changes its nodes. */
async function accountVariant(name: string, edit: (nodes: Record<string, unknown>[]) => Record<string, unknown>[], base = "account-settings.yamlld"): Promise<string> {
  const { readUjgText } = await import("../../model-ujg/src/text.js");
  const raw = readUjgText(await readFile(fixture(base), "utf8")) as { nodes: Record<string, unknown>[] };
  raw.nodes = edit(raw.nodes);
  const path = join(directory, `${base.replace(".yamlld", "")}-${name}.yamlld`);
  await writeFile(path, stringify(raw));
  return path;
}

/** `transition` performed by the key that the object at `locator` announces through aria-keyshortcuts. */
const shortcutMaterialization = (id: string, transition: string, locator: string) => [
  { id, type: "TransitionMaterialization", materializationTransition: transition, materializationModality: "ujgobservability:keyboard", materializationSteps: [`${id}:shortcut`] },
  { id: `${id}:shortcut`, type: "ShortcutStep", stepLocator: locator }
];

/** The Cancel Transition performed by Escape instead of by its button: the same Command and Transition. */
const escapingCancel = (nodes: Record<string, unknown>[]) => [
  ...nodes.filter((node) => !String(node.id).startsWith("urn:material:cancel")),
  ...shortcutMaterialization("urn:material:escape", "urn:t:cancel", "urn:locator:settings")
];

const escapeConfiguration = () => accountVariant("escape", escapingCancel);

/** A Surface of `graphNode`, observed as the one object of `role` named `name`. */
const namedSurface = (id: string, graphNode: string, event: "presence" | "activate", role: string, name: string) => [
  { id: `urn:surface:${id}`, type: "Surface", graphNode },
  { id: `urn:binding:${id}`, type: "ObservationBinding", observeSurface: `urn:surface:${id}`, observationEvent: `urn:observation-event:${event}`, expectedMatchCount: 1, locators: [`urn:locator:${id}`] },
  { id: `urn:locator:${id}`, type: "AccessibleLocator", role, accessibleName: `urn:name:${id}` },
  { id: `urn:name:${id}`, type: "MessageMeta", defaultLocale: "urn:locale:en" },
  { id: `urn:name:${id}-en`, type: "Message", messageMeta: `urn:name:${id}`, locale: "urn:locale:en", messageValue: name }
];

/** `transition` performed by a Tab move to each of `locators` in turn, then activation of the last. */
function tabbedMaterialization(id: string, transition: string, locators: readonly string[], move = "ujgoperability:nextStop") {
  const moves = locators.map((locator, index) => ({ id: `${id}:tab-${index}`, type: "MoveStep", stepMoveKind: move, stepLocator: locator, ...(index ? { previousStep: `${id}:tab-${index - 1}` } : {}) }));
  const activate = { id: `${id}:activate`, type: "ActivationStep", previousStep: moves.at(-1)!.id, stepLocator: locators.at(-1) };
  return [
    { id, type: "TransitionMaterialization", materializationTransition: transition, materializationModality: "ujgobservability:keyboard", materializationSteps: [...moves.map((step) => step.id), activate.id] },
    ...moves, activate
  ];
}

/**
 * account-settings.yamlld with a Confirmation that Settings invokes from its last control, dismissed by Escape or left
 * by an OutgoingTransition to the signed-out Account. A dismissal returns focus to that control, so Settings is dismissed
 * by Escape too. Settings is observed as that control collapsed: only a dismissed Confirmation shows it.
 */
const confirmationConfiguration = () => accountVariant("confirmation", (nodes) => {
  (find(nodes, "urn:state:settings").toEntryTransitions as unknown[]).push(
    { type: "InvokingTransition", id: "urn:inv:confirm", label: "Delete data", toEntry: "urn:entry:confirmation", command: "urn:command:delete" });
  find(nodes, "urn:binding:settings").locators = ["urn:locator:collapsed-delete"];
  return [
    ...escapingCancel(nodes),
    {
      type: "Journey", id: "urn:journey:confirmation", label: "Confirmation", defaultEntry: "urn:entry:confirmation",
      entries: [{ type: "JourneyEntry", id: "urn:entry:confirmation", state: "urn:state:confirmation" }],
      states: [{
        type: "State", id: "urn:state:confirmation", label: "Confirmation",
        toEntryTransitions: [{ type: "OutgoingTransition", id: "urn:out:sign-out-all", label: "Log off everywhere", toEntry: "urn:entry:signed-out", command: "urn:command:sign-out-all" }]
      }],
      exits: [{ type: "JourneyExit", id: "urn:exit:kept", label: "Kept" }],
      transitions: [{ type: "Transition", id: "urn:t:keep", label: "Keep data", from: "urn:state:confirmation", to: "urn:exit:kept", command: "urn:command:keep" }]
    },
    { type: "Command", id: "urn:command:delete", label: "Delete data" },
    { type: "Command", id: "urn:command:keep", label: "Keep" },
    { type: "Command", id: "urn:command:sign-out-all", label: "Log off everywhere" },
    ...namedSurface("confirmation", "urn:state:confirmation", "presence", "dialog", "Confirmation"),
    ...namedSurface("delete", "urn:command:delete", "activate", "button", "Delete data"),
    ...namedSurface("keep", "urn:command:keep", "activate", "button", "Keep"),
    ...namedSurface("sign-out-all", "urn:command:sign-out-all", "activate", "button", "Log off everywhere"),
    { id: "urn:locator:collapsed-delete", type: "AccessibleLocator", role: "button", accessibleName: "urn:name:delete", accessibleFeatures: ["urn:feature:collapsed"], contextLocators: ["urn:locator:settings"] },
    ...tabbedMaterialization("urn:material:confirm", "urn:inv:confirm", ["urn:locator:cancel", "urn:locator:sign-out", "urn:locator:delete"]),
    ...shortcutMaterialization("urn:material:keep", "urn:t:keep", "urn:locator:confirmation"),
    ...tabbedMaterialization("urn:material:sign-out-all", "urn:out:sign-out-all", ["urn:locator:sign-out-all"])
  ];
});

/** A host-managed run of one Scenario or test resolver path over the page `html`, with focus-restore checks and Operability evidence. */
async function runOperable(name: string, html: string, journey: Pick<HostSuite, "source" | "select" | "resolver">) {
  const htmlPath = join(directory, `${name}.html`);
  const openings = join(directory, `${name}.openings`);
  await writeFile(htmlPath, html);
  await writeFile(openings, "");
  const { runResult, saved } = await runHostSuite(name, {
    url: pathToFileURL(htmlPath).href, ...journey, openings, focus: true,
    observers: [{ use: join(packages, "observer-operability/src/plugin.ts"), options: { id: "operability" } }]
  });
  const operations = saved.tests[0]!.result.evidence.executions[0]!.operations;
  const operability = saved.tests[0]!.observers.find(isOperabilityOutput);
  assert.ok(operability, "the run record carries Operability evidence");
  const operationOf = (graphNodeId: string) => operations.find((operation) => operation.source?.references?.graphNodeId === graphNodeId)!.operationId;
  return {
    runResult,
    executed: saved.tests[0]!.result.ok,
    operations,
    steps: operations.map((operation) => `${operation.source?.references?.graphNodeId} ${operation.outcome.kind}`),
    /** The physical input performed for the movement `edge`. */
    input: (edge: string) => operability.evidence.actions.filter((action) => action.operationId === operationOf(edge))
      .map((action) => `${action.command} ${action.gesture} ${action.status} ${action.materializationId}`),
    checks: saved.tests[0]!.observers[0]!.checks ?? [],
    openings: (await readFile(openings, "utf8")).split("\n").filter(Boolean)
  };
}

const accountResolvers: Readonly<Record<string, HostSuite["resolver"]>> = {
  "urn:scenario:save": withSelect([{ command: "urn:command:open-settings" }, { command: "urn:command:save" }]).resolver,
  "urn:scenario:cancel": withSelect([{ command: "urn:command:open-settings" }, { command: "urn:command:cancel" }]).resolver,
  "urn:scenario:sign-out": withSelect([{ command: "urn:command:open-settings" }, { command: "urn:command:sign-out" }, { command: "urn:command:help" }]).resolver
};

const runAccount = (name: string, select: string, defects: AccountDefects = {}, source = fixture("account-settings.yamlld"), resolver: HostSuite["resolver"] = accountResolvers[select]) =>
  runOperable(name, accountPage(defects), { source, select, ...(resolver ? { resolver } : {}) });

const invoked = ["urn:state:overview passed", "urn:inv:settings passed", "urn:state:settings passed"];
const declared = async () => fixture("account-settings.yamlld");
const dismissals = {
  "Save": { source: declared, scenario: "urn:scenario:save", edge: "urn:t:save", input: ["activate Space completed urn:material:save"] },
  "the Cancel button": { source: declared, scenario: "urn:scenario:cancel", edge: "urn:t:cancel", input: ["move Tab completed urn:material:cancel", "activate Space completed urn:material:cancel"] },
  "Escape": { source: escapeConfiguration, scenario: "urn:scenario:cancel", edge: "urn:t:cancel", input: ["shortcut Escape completed urn:material:escape"] }
} as const;

for (const [name, { source, scenario, edge, input }] of Object.entries(dismissals)) {
  test(`${name} dismisses Settings in Chromium: the same Account stay resumes with focus restored`, async () => {
    const run = await runAccount(`account-${name.replaceAll(" ", "-")}`, scenario, {}, await source());
    assert.equal(run.runResult.ok, true, JSON.stringify(run.runResult.tests[0]));
    assert.deepEqual(run.steps, [...invoked, `${edge} passed`, "urn:state:overview passed"]);
    assert.deepEqual(run.input(edge), input);
    assert.equal(run.operations[4]!.source!.references!.occurrenceId, run.operations[0]!.source!.references!.occurrenceId);
    assert.deepEqual(run.checks.map((check) => check.status), ["passed"]);
    assert.deepEqual(run.openings, ["site.account"]);
  });
}

const signOutInput = ["move Tab completed urn:material:sign-out", "move Tab completed urn:material:sign-out", "activate Space completed urn:material:sign-out"];

test("Sign out in Chromium leaves Settings and the signed-in Account for a fresh signed-out Account, with no return to verify", async () => {
  const run = await runAccount("account-sign-out", "urn:scenario:sign-out");
  assert.equal(run.runResult.ok, true, JSON.stringify(run.runResult.tests[0]));
  assert.deepEqual(run.steps, [...invoked, "urn:out:sign-out passed", "urn:state:guest passed", "urn:t:help passed", "urn:state:help passed"]);
  assert.deepEqual(run.input("urn:out:sign-out"), signOutInput);
  assert.deepEqual(run.checks, []);
  assert.deepEqual(run.openings, ["site.account"], "neither the signed-out entry nor any other is opened by the departure");
});

test("Escape that leaves Settings open fails in Chromium at the signed-in observation, after the key was performed", async () => {
  const run = await runAccount("account-escape-stays", "urn:scenario:cancel", { onKeydown: `if (event.key === "Escape") event.preventDefault();` }, await escapeConfiguration());
  assert.equal(run.runResult.ok, false);
  assert.deepEqual(run.input("urn:t:cancel"), ["shortcut Escape completed urn:material:escape"]);
  assert.deepEqual(run.steps, [...invoked, "urn:t:cancel passed", "urn:state:overview failed"]);
});

test("Escape that dismisses Settings but loses focus passes the observations and fails the focus-restore check", async () => {
  const run = await runAccount("account-escape-drops-focus", "urn:scenario:cancel", { onClose: "document.activeElement?.blur?.();" }, await escapeConfiguration());
  assert.equal(run.executed, true);
  assert.equal(run.runResult.ok, false);
  assert.deepEqual(run.steps, [...invoked, "urn:t:cancel passed", "urn:state:overview passed"]);
  assert.deepEqual(run.checks.map((check) => check.status), ["failed"]);
  assert.match(run.checks[0]!.message ?? "", /no object has focus/);
});

test("Sign out that only closes the dialog fails at the signed-out destination, after the input was performed", async () => {
  const run = await runAccount("account-sign-out-stays", "urn:scenario:sign-out", { signOut: `$("settings").close();` });
  assert.equal(run.runResult.ok, false);
  assert.deepEqual(run.input("urn:out:sign-out"), signOutInput);
  assert.deepEqual(run.steps, [...invoked, "urn:out:sign-out passed", "urn:state:guest failed"]);
});

const nestedInvoked = [...invoked, "urn:inv:confirm passed", "urn:state:confirmation passed"];
const kept = [...nestedInvoked, "urn:t:keep passed", "urn:state:settings passed", "urn:t:cancel passed", "urn:state:overview passed"];

/** A host-managed run through the Confirmation that Settings invokes, leaving it by the `leave` path. */
const runConfirmation = async (name: string, leave: string, defects: AccountDefects = {}) =>
  runAccount(name, "urn:journey:account", defects, await confirmationConfiguration(), { use: "test/account-confirmation", policies: { leave } });

test("Escape dismisses Confirmation, then Settings, in Chromium: each stay resumes with focus on the control that opened it", async () => {
  const run = await runConfirmation("account-confirm-keep", "keep");
  assert.equal(run.runResult.ok, true, JSON.stringify(run.runResult.tests[0]));
  assert.deepEqual(run.steps, kept);
  assert.deepEqual(run.input("urn:inv:confirm"), ["move Tab completed urn:material:confirm", "move Tab completed urn:material:confirm", "move Tab completed urn:material:confirm", "activate Space completed urn:material:confirm"]);
  assert.deepEqual(run.input("urn:t:keep"), ["shortcut Escape completed urn:material:keep"]);
  assert.deepEqual(run.input("urn:t:cancel"), ["shortcut Escape completed urn:material:escape"]);
  const occurrence = (index: number) => run.operations[index]!.source!.references!.occurrenceId;
  assert.deepEqual([occurrence(6), occurrence(8)], [occurrence(2), occurrence(0)], "Settings and Account resume their own occurrences");
  assert.deepEqual(run.checks.map((check) => check.status), ["passed", "passed"]);
  assert.deepEqual(run.openings, ["site.account"]);
});

test("Escape that leaves Confirmation open fails in Chromium at the Settings observation, after the key was performed", async () => {
  const run = await runConfirmation("account-confirm-stays", "keep", { onConfirmKeydown: `if (event.key === "Escape") event.preventDefault();` });
  assert.equal(run.runResult.ok, false);
  assert.deepEqual(run.input("urn:t:keep"), ["shortcut Escape completed urn:material:keep"]);
  assert.deepEqual(run.steps, [...nestedInvoked, "urn:t:keep passed", "urn:state:settings failed"]);
});

test("A Confirmation that returns focus to the wrong Settings control fails only its own focus-restore check", async () => {
  const run = await runConfirmation("account-confirm-wrong-focus", "keep", { onConfirmClose: `$("save").focus();` });
  assert.equal(run.executed, true);
  assert.equal(run.runResult.ok, false);
  assert.deepEqual(run.steps, kept);
  assert.deepEqual(run.checks.map((check) => check.status), ["failed", "passed"]);
  assert.match(run.checks[0]!.message ?? "", /Focus did not return to the control that performed Delete data/);
});

test("Log off everywhere from Confirmation leaves both invocations for a fresh signed-out Account, with no return to verify", async () => {
  const run = await runConfirmation("account-confirm-sign-out", "sign-out");
  assert.equal(run.runResult.ok, true, JSON.stringify(run.runResult.tests[0]));
  assert.deepEqual(run.steps, [...nestedInvoked, "urn:out:sign-out-all passed", "urn:state:guest passed", "urn:t:help passed", "urn:state:help passed"]);
  assert.deepEqual(run.input("urn:out:sign-out-all"), ["move Tab completed urn:material:sign-out-all", "activate Space completed urn:material:sign-out-all"]);
  assert.deepEqual(run.checks, []);
  assert.deepEqual(run.openings, ["site.account"]);
});

test("Log off everywhere that only closes both dialogs fails at the signed-out destination, after the input was performed", async () => {
  const run = await runConfirmation("account-confirm-sign-out-stays", "sign-out", { signOutAll: `$("confirm").close(); $("settings").close();` });
  assert.equal(run.runResult.ok, false);
  assert.deepEqual(run.steps, [...nestedInvoked, "urn:out:sign-out-all passed", "urn:state:guest failed"]);
});

type NotificationDefects = Readonly<{ show?: string; onRead?: string; onDismiss?: string; onClose?: string; onSave?: string; onSettingsClose?: string }>;

/**
 * The account-notifications.yamlld application. Settings and Preferences are non-modal panels inside the Application, so
 * Notifications stays operable behind Settings, and All clear replaces the Application only once Settings is closed. A
 * non-modal dialog does not dismiss on Escape by itself; each defect changes what one interaction does. Preferences is
 * saved by Alt+S, wherever focus is.
 */
const notificationsPage = ({
  show = "show", onRead = `$("inbox").hidden = true; $("message").hidden = false; $("dismiss").focus();`,
  onDismiss = "completeWhenClosed();", onClose = "", onSave = "", onSettingsClose = ""
}: NotificationDefects) => `<title>Application</title>
<main id="application">
<dialog aria-label="Preferences" id="preferences" aria-keyshortcuts="Alt+S"><button id="save" autofocus>Save</button></dialog>
<section role="region" aria-label="Account"><button id="open" aria-haspopup="dialog" aria-expanded="false">Open settings</button></section>
<section role="region" aria-label="Inbox" id="inbox"><button id="open-preferences" aria-haspopup="dialog" aria-expanded="false">Open preferences</button> <button id="mark">Mark read</button></section>
<section role="region" aria-label="Read message" id="message" hidden><button id="dismiss">Dismiss</button></section>
<dialog aria-label="Settings" id="settings" aria-keyshortcuts="Escape"><button id="close" autofocus>Close</button> <button id="sign-out">Sign out</button> <button id="delete" aria-haspopup="dialog" aria-expanded="false">Delete data</button></dialog>
<dialog aria-label="Confirmation" id="confirm" aria-keyshortcuts="Alt+K"><button id="keep" autofocus>Keep</button></dialog>
</main>
<section role="region" aria-label="All clear" id="all-clear" tabindex="-1" hidden><p>No messages left</p></section>
<section role="region" aria-label="Signed out" id="guest" tabindex="-1" hidden><p>Signed out</p></section>
<script>
const $ = (id) => document.getElementById(id);
let cleared = false;
const replaceApplication = (id) => { $("application").hidden = true; $(id).hidden = false; $(id).focus(); };
const completeWhenClosed = () => { if (cleared && !$("settings").open) replaceApplication("all-clear"); };
const closeSettings = () => {
  $("settings").close(); $("open").setAttribute("aria-expanded", "false"); $("open").focus(); ${onClose}
  ${onSettingsClose}
  completeWhenClosed();
};
const closePreferences = () => {
  $("preferences").close(); $("open-preferences").setAttribute("aria-expanded", "false"); $("open-preferences").focus(); ${onSave}
};
const closeConfirm = () => { $("confirm").close(); $("delete").setAttribute("aria-expanded", "false"); $("delete").focus(); };
$("open-preferences").addEventListener("click", () => { $("preferences").show(); $("open-preferences").setAttribute("aria-expanded", "true"); });
$("save").addEventListener("click", closePreferences);
$("delete").addEventListener("click", () => { $("confirm").show(); $("delete").setAttribute("aria-expanded", "true"); });
$("keep").addEventListener("click", closeConfirm);
$("open").addEventListener("click", () => { $("settings").${show}(); $("open").setAttribute("aria-expanded", "true"); });
$("mark").addEventListener("click", () => { ${onRead} });
$("dismiss").addEventListener("click", () => { cleared = true; $("message").hidden = true; $("close").focus(); ${onDismiss} });
$("close").addEventListener("click", closeSettings);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && $("settings").open && !$("confirm").open) closeSettings();
  if (event.altKey && event.code === "KeyK" && $("confirm").open) closeConfirm();
  if (event.altKey && event.code === "KeyS" && $("preferences").open) closePreferences();
});
$("sign-out").addEventListener("click", () => { $("settings").close(); replaceApplication("guest"); });
</script>`;

/** A host-managed run in which Notifications advances while Settings is open, going on by the `leave` path. */
const runNotifications = (name: string, leave: string, defects: NotificationDefects = {}) => runOperable(name, notificationsPage(defects), {
  source: fixture("account-notifications.yamlld"), select: "urn:journey:app", resolver: { use: "test/account-notifications", policies: { leave } }
});

const readBehind = [
  "urn:state:account passed", "urn:state:inbox passed", "urn:inv:settings passed", "urn:state:settings passed", "urn:state:inbox passed",
  "urn:t:read passed", "urn:state:settings passed", "urn:state:read passed"
];
const dismissedBehind = [...readBehind, "urn:t:clear passed", "urn:state:settings passed"];
const returned = [...readBehind, "urn:t:close passed", "urn:state:account passed", "urn:state:read passed"];

test("Notifications advances by keyboard behind the open Settings in Chromium, and the same Account stay resumes with focus restored", async () => {
  const run = await runNotifications("notifications-return", "return");
  assert.equal(run.runResult.ok, true, JSON.stringify(run.runResult.tests[0]));
  assert.deepEqual(run.steps, returned);
  assert.deepEqual(run.input("urn:t:read"), ["move Shift+Tab completed urn:material:read", "activate Space completed urn:material:read"]);
  assert.deepEqual(run.input("urn:t:close"), ["shortcut Escape completed urn:material:close"]);
  assert.equal(run.operations[9]!.source!.references!.occurrenceId, run.operations[0]!.source!.references!.occurrenceId, "Account resumes its own occurrence");
  assert.deepEqual(run.checks.map((check) => check.status), ["passed"]);
  assert.deepEqual(run.openings, ["site.application"]);
});

test("Dismissing the last message behind Settings shows All clear in Chromium only once Settings is closed", async () => {
  const run = await runNotifications("notifications-exit", "exit");
  assert.equal(run.runResult.ok, true, JSON.stringify(run.runResult.tests[0]));
  assert.deepEqual(run.steps, [...dismissedBehind, "urn:t:close passed", "urn:t:all-clear passed", "urn:state:all-clear passed"]);
  assert.deepEqual(run.input("urn:t:all-clear"), [], "the continuation takes no input");
  assert.deepEqual(run.checks, [], "the continuation removes the resumed Account, so there is no focus to restore");
  assert.deepEqual(run.openings, ["site.application"]);
});

test("Sign out behind a finished Notifications in Chromium discards its continuation: All clear is never taken", async () => {
  const run = await runNotifications("notifications-cancel", "cancel");
  assert.equal(run.runResult.ok, true, JSON.stringify(run.runResult.tests[0]));
  assert.deepEqual(run.steps, [...dismissedBehind, "urn:out:sign-out passed", "urn:state:signed-out passed"]);
  assert.deepEqual(run.checks, []);
});

test("Mark read that changes nothing fails in Chromium at the Read message observation, after the input was performed", async () => {
  const run = await runNotifications("notifications-read-stays", "return", { onRead: "" });
  assert.equal(run.runResult.ok, false);
  assert.deepEqual(run.input("urn:t:read"), ["move Shift+Tab completed urn:material:read", "activate Space completed urn:material:read"]);
  assert.deepEqual(run.steps, [...readBehind.slice(0, -1), "urn:state:read failed"]);
});

test("Settings opened as a modal dialog blocks Notifications: the sibling input fails in Chromium", async () => {
  const run = await runNotifications("notifications-modal", "return", { show: "showModal" });
  assert.equal(run.runResult.ok, false);
  assert.deepEqual(run.input("urn:t:read"), ["move Shift+Tab failed urn:material:read"]);
  assert.deepEqual(run.steps, [...readBehind.slice(0, 5), "urn:t:read failed"]);
});

test("A Settings return that hides Account fails in Chromium at the retained source observation", async () => {
  const run = await runNotifications("notifications-account-gone", "return", { onClose: `$("open").parentElement.hidden = true;` });
  assert.equal(run.runResult.ok, false);
  assert.deepEqual(run.steps, [...readBehind, "urn:t:close passed", "urn:state:account failed"]);
});

test("A Settings return that drops focus passes the observations and fails the focus-restore check", async () => {
  const run = await runNotifications("notifications-drops-focus", "return", { onClose: "document.activeElement.blur();" });
  assert.equal(run.executed, true);
  assert.equal(run.runResult.ok, false);
  assert.deepEqual(run.steps, returned);
  assert.deepEqual(run.checks.map((check) => check.status), ["failed"]);
  assert.match(run.checks[0]!.message ?? "", /no object has focus/);
});

test("All clear shown while Settings is still open fails in Chromium at the Settings observation", async () => {
  const run = await runNotifications("notifications-early-all-clear", "exit", { onDismiss: `replaceApplication("all-clear");` });
  assert.equal(run.runResult.ok, false);
  assert.deepEqual(run.steps, [...readBehind, "urn:t:clear passed", "urn:state:settings failed"]);
});

/**
 * account-notifications.yamlld reaches Open preferences by Tab from the start of the page, as when Preferences opens first;
 * once Settings is open, focus is on Close, and two Shift+Tab reach it past Mark read.
 */
const preferencesAfterSettings = () => accountVariant("preferences-after-settings", (nodes) => [
  ...nodes.filter((node) => !String(node.id).startsWith("urn:material:open-preferences")),
  ...tabbedMaterialization("urn:material:open-preferences", "urn:inv:preferences", ["urn:locator:mark-read", "urn:locator:open-preferences"], "ujgoperability:previousStop")
], "account-notifications.yamlld");

/** Settings invokes Confirmation while Preferences is already open; Settings is observed as its collapsed Delete button. */
const preferencesNestedConfiguration = () => accountVariant("preferences-nested", (nodes) => {
  (find(nodes, "urn:state:settings").toEntryTransitions as unknown[]).push(
    { type: "InvokingTransition", id: "urn:inv:confirm", label: "Delete data", toEntry: "urn:entry:confirmation", command: "urn:command:delete" });
  find(nodes, "urn:binding:settings").locators = ["urn:locator:collapsed-delete"];
  return [
    ...nodes.filter((node) => !String(node.id).startsWith("urn:material:open-preferences")),
    ...tabbedMaterialization("urn:material:open-preferences", "urn:inv:preferences", ["urn:locator:mark-read", "urn:locator:open-preferences"], "ujgoperability:previousStop"),
    {
      type: "Journey", id: "urn:journey:confirmation", label: "Confirmation", defaultEntry: "urn:entry:confirmation",
      entries: [{ type: "JourneyEntry", id: "urn:entry:confirmation", state: "urn:state:confirmation" }],
      states: [{ type: "State", id: "urn:state:confirmation", label: "Confirmation" }],
      exits: [{ type: "JourneyExit", id: "urn:exit:kept", label: "Kept" }],
      transitions: [{ type: "Transition", id: "urn:t:keep", label: "Keep data", from: "urn:state:confirmation", to: "urn:exit:kept", command: "urn:command:keep" }]
    },
    { type: "Command", id: "urn:command:delete", label: "Delete data" },
    { type: "Command", id: "urn:command:keep", label: "Keep" },
    ...namedSurface("confirmation", "urn:state:confirmation", "presence", "dialog", "Confirmation"),
    ...namedSurface("delete", "urn:command:delete", "activate", "button", "Delete data"),
    ...namedSurface("keep", "urn:command:keep", "activate", "button", "Keep"),
    { id: "urn:locator:collapsed-delete", type: "AccessibleLocator", role: "button", accessibleName: "urn:name:delete", accessibleFeatures: ["urn:feature:collapsed"], contextLocators: ["urn:locator:settings"] },
    ...tabbedMaterialization("urn:material:confirm", "urn:inv:confirm", ["urn:locator:open-settings", "urn:locator:open-preferences", "urn:locator:mark-read", "urn:locator:close", "urn:locator:sign-out", "urn:locator:delete"]),
    ...shortcutMaterialization("urn:material:keep", "urn:t:keep", "urn:locator:confirmation")
  ];
}, "account-notifications.yamlld");

/** A host-managed run in which Settings and Preferences are open at once, `start` and `finish` choosing which comes first. */
const runPreferences = async (name: string, start: string, finish: string, defects: NotificationDefects = {}, nested = "none") => runOperable(name, notificationsPage(defects), {
  source: nested === "confirm" ? await preferencesNestedConfiguration() : start === "settings" ? await preferencesAfterSettings() : fixture("account-notifications.yamlld"),
  select: "urn:journey:app", resolver: { use: "test/account-preferences", policies: { start, nested, finish } }
});

const preferencesPaths = [
  ["settings", "settings"], ["settings", "preferences"], ["preferences", "settings"], ["preferences", "preferences"]
] as const;

const bothOpenByStart = {
  settings: ["urn:state:account passed", "urn:state:inbox passed", "urn:inv:settings passed", "urn:state:settings passed", "urn:state:inbox passed", "urn:inv:preferences passed", "urn:state:settings passed", "urn:state:preferences passed"],
  preferences: ["urn:state:account passed", "urn:state:inbox passed", "urn:inv:preferences passed", "urn:state:account passed", "urn:state:preferences passed", "urn:inv:settings passed", "urn:state:settings passed", "urn:state:preferences passed"]
} as const;
const closeByFinish = {
  settings: ["urn:t:close passed", "urn:state:account passed", "urn:state:preferences passed", "urn:t:save passed", "urn:state:account passed", "urn:state:inbox passed"],
  preferences: ["urn:t:save passed", "urn:state:settings passed", "urn:state:inbox passed", "urn:t:close passed", "urn:state:account passed", "urn:state:inbox passed"]
} as const;

for (const [start, finish] of preferencesPaths) {
  test(`Settings and Preferences open independently (${start} first) and complete in either order (${finish} first) in Chromium, each resuming its own source with focus restored`, async () => {
    const run = await runPreferences(`preferences-${start}-${finish}`, start, finish);
    assert.equal(run.runResult.ok, true, JSON.stringify(run.runResult.tests[0]));
    assert.deepEqual(run.steps, [...bothOpenByStart[start], ...closeByFinish[finish]]);
    assert.deepEqual(run.checks.map((check) => check.status), ["passed", "passed"]);
    assert.deepEqual(run.openings, ["site.application"]);
    const occurrence = (index: number) => run.operations[index]!.source!.references!.occurrenceId;
    assert.equal(occurrence(finish === "settings" ? 9 : 12), occurrence(0), "Account resumes its own occurrence");
    assert.equal(occurrence(13), occurrence(1), "Inbox resumes its own occurrence");
    assert.equal(run.input("urn:t:close").at(-1)?.startsWith("shortcut Escape completed"), true);
    assert.equal(run.input("urn:t:save").at(-1)?.startsWith("shortcut Alt+S completed"), true);
  });
}

test("a nested Confirmation inside Settings completes while Preferences remains open in Chromium, restoring focus at every return", async () => {
  const run = await runPreferences("preferences-nested-confirm", "settings", "settings", {}, "confirm");
  assert.equal(run.runResult.ok, true, JSON.stringify(run.runResult.tests[0]));
  assert.deepEqual(run.steps, [
    ...bothOpenByStart.settings,
    "urn:inv:confirm passed", "urn:state:confirmation passed", "urn:state:preferences passed",
    "urn:t:keep passed", "urn:state:settings passed", "urn:state:preferences passed",
    ...closeByFinish.settings
  ]);
  assert.deepEqual(run.checks.map((check) => check.status), ["passed", "passed", "passed"]);
  const occurrence = (index: number) => run.operations[index]!.source!.references!.occurrenceId;
  assert.equal(occurrence(12), occurrence(3), "Settings resumes its own occurrence");
  assert.equal(occurrence(15), occurrence(0), "Account resumes its own occurrence");
  assert.equal(occurrence(19), occurrence(1), "Inbox resumes its own occurrence");
});

test("closing Settings in Chromium while it also closes Preferences fails at the remaining Preferences observation", async () => {
  const run = await runPreferences("preferences-premature-close", "settings", "settings", { onSettingsClose: `$("preferences").close();` });
  assert.equal(run.runResult.ok, false);
  assert.deepEqual(run.steps, [...bothOpenByStart.settings, "urn:t:close passed", "urn:state:account passed", "urn:state:preferences failed"]);
});

test("Save returning focus to the Settings opener in Chromium fails only the Preferences focus-restore check", async () => {
  const run = await runPreferences("preferences-wrong-focus", "settings", "settings", { onSave: `$("open").focus();` });
  assert.equal(run.executed, true);
  assert.equal(run.runResult.ok, false);
  assert.deepEqual(run.steps, [...bothOpenByStart.settings, ...closeByFinish.settings]);
  assert.deepEqual(run.checks.map((check) => check.status), ["passed", "failed"]);
  assert.match(run.checks[1]!.message ?? "", /Focus did not return to the control that performed Open preferences/);
});

test("Save that hides Inbox in Chromium fails at the resumed Inbox observation, after the shortcut was performed", async () => {
  const run = await runPreferences("preferences-inbox-gone", "settings", "settings", { onSave: `$("inbox").hidden = true;` });
  assert.equal(run.runResult.ok, false);
  assert.deepEqual(run.input("urn:t:save"), ["shortcut Alt+S completed urn:material:save"]);
  assert.deepEqual(run.steps, [...bothOpenByStart.settings, "urn:t:close passed", "urn:state:account passed", "urn:state:preferences passed", "urn:t:save passed", "urn:state:account passed", "urn:state:inbox failed"]);
});
