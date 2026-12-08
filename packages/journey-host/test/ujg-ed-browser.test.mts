// Editor's-draft CompositionTransitions against real local pages in Chromium. The sticky header opens a body category
// through its keyboard materialization, by a custom resolver from a model extension, while the header and the footer
// stay; a page that shows the wrong body, or loses the header, fails. The website, with the default Scenario resolver
// and no configuration, opens a category from its retained Header and submits the category's form. Set
// JOURNEY_MESH_CHROMIUM to use an installed Chromium executable.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { entryOpeningOf, pointAtMoveKindId, pointerInputModalityId, type JourneyPlan, type TransitionPlanOperation } from "@openuji/journey-execution-model";
import { testPassed } from "@openuji/journey-run-record";
import { readRunRecord } from "@openuji/journey-run-record/node";
import { runJourney, type RunResult } from "@openuji/journey-runner";
import type { Browser } from "playwright";
import { stringify } from "yaml";
import { playwrightExecutor, playwrightShortcutExtension } from "../../journey-executor-playwright/src/index.js";
import { journeyMeshPlugin as focusExtension } from "../../journey-focus/src/extension.js";
import { focusRestoreObserver } from "../../journey-focus/src/observer.js";
import { journeyMeshPlugin } from "../../journey-model-ujg/src/plugin.js";
import { runSuite } from "../src/index.js";
import { journeyMeshPlugin as websiteExtension } from "./fixtures/ujg-website-extension.js";

const { chromium } = createRequire(new URL("../../journey-executor-playwright/package.json", import.meta.url))("playwright") as typeof import("playwright");
const packages = fileURLToPath(new URL("../../", import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`../../journey-model-ujg/test/fixtures/ed/executable/${name}`, import.meta.url));

let browser: Browser;
let directory: string;
let header: JourneyPlan;
let website: JourneyPlan;
let dialog: JourneyPlan;
let dialogChecked: JourneyPlan;
before(async () => {
  browser = await chromium.launch({ headless: true, ...(process.env.JOURNEY_MESH_CHROMIUM ? { executablePath: process.env.JOURNEY_MESH_CHROMIUM } : {}) });
  directory = await mkdtemp(join(tmpdir(), "ujg-ed-browser-"));
  const compiler = await journeyMeshPlugin.create(undefined, {} as never, {
    extensions: {
      test: await websiteExtension.create(undefined, {} as never),
      focus: await focusExtension.create(undefined, {} as never)
    }
  });
  header = await compiler.compile(fixture("header.yamlld"), "urn:scenario:browse", { resolver: { use: "test/open-category" } });
  website = await compiler.compile(fixture("website.yamlld"), "urn:scenario:website");
  dialog = await compiler.compile(fixture("dialog.yamlld"), "urn:scenario:share");
  dialogChecked = await compiler.compile(fixture("dialog.yamlld"), "urn:scenario:share", { checks: ["focus/restore"] });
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
  const inputModalityProfile = operation.activation.requiredInputModalityProfiles[0]!;
  const modality = inputModalityProfile.modalities[0]!;
  const materialization = (operation.materializations ?? []).find((item) => item.modality.id === modality.id);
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

async function runCheckedBrowser(name: string, plan: JourneyPlan, html: string, selectModality = selectInputModality) {
  const file = join(directory, `${name}.html`);
  await writeFile(file, html);
  const client = Object.freeze({
    name: "local-page",
    resolveEntry: () => Object.freeze({ kind: "url" as const, url: pathToFileURL(file).href }),
    resolveTransitionValue: () => undefined
  });
  const observer = focusRestoreObserver();
  const result = await runJourney({
    runId: name,
    plan,
    inputModes: [{ id: "mode", selectInputModality: selectModality }],
    executor: playwrightExecutor({ client, browser, executionObservers: [observer], assertionTimeoutMs: 1_500 })
  });
  const output = observer.output(result);
  const checkObservers = Object.fromEntries((plan.checks ?? []).map((check) => [check.id, output.id]));
  const ok = testPassed({ plan, checkObservers, result, observers: [output], observerErrors: result.observerErrors ?? [] });
  return { result, output, ok, check: output.checks?.[0] };
}

test("end-to-end host runSuite with @openuji/journey-focus verifies restoring dialog passes and focus left on body fails", async () => {
  const webPlatform = import.meta.resolve("@openuji/journey-platform-web");
  const clientPlugin = join(directory, "local-file-client.mjs");
  await writeFile(clientPlugin, `
import { webClientContract } from ${JSON.stringify(webPlatform)};
export const journeyMeshPlugin = {
  kind: "client",
  clientContract: webClientContract,
  parse(options) { return options; },
  create(options) {
    return { name: "local-file", resolveEntry: () => ({ kind: "url", url: options.url }), resolveTransitionValue: () => undefined };
  }
};
`);
  const runDialogSuite = async (name: string, html: string) => {
    const htmlPath = join(directory, `${name}.html`);
    const configPath = join(directory, `${name}.yaml`);
    const outputDir = join(directory, `out-${name}`);
    await writeFile(htmlPath, html);
    await writeFile(configPath, stringify({
      kind: "suite", outputDir,
      model: { use: join(packages, "journey-model-ujg/src/plugin.ts"), extensions: [{ id: "focus", use: join(packages, "journey-focus/src/extension.ts") }] },
      modalitySelectors: { keyboard: { use: join(packages, "journey-modality-selectors/src/plugin.ts"), options: { preset: "keyboard-only" } } },
      executors: {
        web: {
          use: join(packages, "journey-executor-playwright/src/plugin.ts"),
          options: {
            headless: true, assertionTimeoutMs: 1_500,
            ...(process.env.JOURNEY_MESH_CHROMIUM ? { launchOptions: { executablePath: process.env.JOURNEY_MESH_CHROMIUM } } : {})
          },
          client: { use: clientPlugin, options: { url: pathToFileURL(htmlPath).href } },
          observers: [{ use: join(packages, "journey-focus/src/observer.ts") }]
        }
      },
      tests: {
        dialog: {
          journeys: [{ id: "pages", source: fixture("dialog.yamlld"), select: "urn:scenario:share", checks: ["focus/restore"], executor: "web" }],
          inputModes: [{ id: "keyboard-only", journeys: { pages: "keyboard" } }]
        }
      }
    }));
    const runResult = await runSuite(configPath);
    const saved = await readRunRecord(outputDir);
    assert.equal(saved.ok, runResult.ok);
    return { runResult, saved };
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

test("focus inside target control, shadow DOM, and aria-activedescendant pass consistently with focusedObject", async () => {
  // 1. Focus returns to a focusable descendant inside the activated control.
  const inside = await runCheckedBrowser("focus-inside", dialogChecked, `<title>Inside</title>
<section role="region" aria-label="Share page"><div role="button" tabindex="0" id="share">Share <span tabindex="0" id="inner">options</span></div></section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
document.getElementById("share").addEventListener("keydown", (e) => { if (e.key === " ") { e.preventDefault(); shareDialog.showModal(); } });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("inner").focus(); });
</script>`);
  assert.equal(inside.ok, true, JSON.stringify(inside.check));

  // 2. Shadow DOM invoking control.
  const shadow = await runCheckedBrowser("focus-shadow", dialogChecked, `<title>Shadow</title>
<section role="region" aria-label="Share page"><share-host id="host"></share-host></section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
const root = document.getElementById("host").attachShadow({ mode: "open" });
const btn = document.createElement("button");
btn.textContent = "Share";
root.appendChild(btn);
btn.addEventListener("click", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); btn.focus(); });
</script>`);
  assert.equal(shadow.ok, true, JSON.stringify(shadow.check));

  // 3. aria-activedescendant focused object matching focusedObject.
  const activeDesc = await runCheckedBrowser("focus-activedesc", dialogChecked, `<title>ActiveDesc</title>
<section role="region" aria-label="Share page">
  <div id="combo" tabindex="0" aria-activedescendant="opt-share"><span role="button" id="opt-share">Share</span></div>
</section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
document.getElementById("combo").addEventListener("keydown", (e) => { if (e.key === " ") { e.preventDefault(); shareDialog.showModal(); } });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("combo").focus(); });
</script>`);
  assert.equal(activeDesc.ok, true, JSON.stringify(activeDesc.check));
});

test("identity: two elements match the locator (right passes, wrong fails) and re-rendered control fails with reason", async () => {
  const twoButtonsHtml = (focusId: string) => `<title>Two</title>
<section role="region" aria-label="Share page">
  <button id="share-1">Share</button>
  <button id="share-2" hidden>Share</button>
</section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
document.getElementById("share-1").addEventListener("click", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => {
  shareDialog.close();
  document.getElementById("share-2").hidden = false;
  document.getElementById(${JSON.stringify(focusId)}).focus();
});
</script>`;

  const right = await runCheckedBrowser("two-right", dialogChecked, twoButtonsHtml("share-1"));
  assert.equal(right.ok, true, JSON.stringify(right.check));

  const wrong = await runCheckedBrowser("two-wrong", dialogChecked, twoButtonsHtml("share-2"));
  assert.equal(wrong.result.ok, true);
  assert.equal(wrong.ok, false);
  assert.equal(wrong.check?.status, "failed");
  assert.match(wrong.check?.message ?? "", /Focus did not return to the control/);

  // Re-rendered control in the exact same DOM position with focus on the replacement clone fails as detached/unknown.
  const rerendered = await runCheckedBrowser("rerendered", dialogChecked, `<title>Rerender</title>
<section role="region" aria-label="Share page"><button id="share">Share</button></section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
document.getElementById("share").addEventListener("click", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => {
  shareDialog.close();
  const original = document.getElementById("share");
  const clone = original.cloneNode(true);
  original.replaceWith(clone);
  clone.focus();
});
</script>`);
  assert.equal(rerendered.result.ok, true);
  assert.equal(rerendered.ok, false);
  assert.equal(rerendered.check?.status, "failed");
  assert.match(rerendered.check?.message ?? "", /no longer in the document/);
});

test("pointer activation captures ancestor control of clicked span, while unrelated overlay hit fails closed (F1)", async () => {
  const pointerModality = { id: pointerInputModalityId };
  const makePointerPlan = (moveToUnrelated: boolean): JourneyPlan => {
    const cloned = structuredClone(dialogChecked) as JourneyPlan;
    const invoke = cloned.operations[1] as TransitionPlanOperation;
    const shareLocator = invoke.activation.bindings[0]!.locators[0]!;
    const unrelatedLocator = { ...shareLocator, id: "urn:loc:other", role: "button", accessibleName: "Other" };
    const close = cloned.operations[3] as TransitionPlanOperation;
    const closeLocator = close.activation.bindings[0]!.locators[0]!;
    const pointerProfile = { id: "urn:profile:pointer", modalities: [pointerModality] };
    (invoke.activation as { requiredInputModalityProfiles: unknown[] }).requiredInputModalityProfiles = [pointerProfile];
    (invoke as { materializations: unknown[] }).materializations = [{
      id: "urn:mat:pointer-share", transitionId: invoke.transition.id, modality: pointerModality,
      steps: [
        { id: "move-share", kind: "move", moveKind: { id: pointAtMoveKindId, type: "move" }, locator: moveToUnrelated ? unrelatedLocator : shareLocator },
        { id: "act-share", kind: "activation", ...(moveToUnrelated ? {} : { locator: shareLocator }) }
      ]
    }];
    (close.activation as { requiredInputModalityProfiles: unknown[] }).requiredInputModalityProfiles = [pointerProfile];
    (close as { materializations: unknown[] }).materializations = [{
      id: "urn:mat:pointer-close", transitionId: close.transition.id, modality: pointerModality,
      steps: [
        { id: "move-close", kind: "move", moveKind: { id: pointAtMoveKindId, type: "move" }, locator: closeLocator },
        { id: "act-close", kind: "activation", locator: closeLocator }
      ]
    }];
    return cloned;
  };

  // Clicking inner <span> inside <button id="share"> captures <button id="share">.
  const nestedSpan = await runCheckedBrowser("pointer-span", makePointerPlan(false), `<title>Pointer</title>
<section role="region" aria-label="Share page"><button id="share"><span id="lbl">Share</span></button></section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
document.getElementById("share").addEventListener("click", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("share").focus(); });
</script>`);
  assert.equal(nestedSpan.ok, true, JSON.stringify(nestedSpan.check));

  // Pointer presses an unrelated element (#other) while the transition's activation control is #share:
  // even when close focuses #other, the unrelated hit must fail closed as unknown (never accepted as valid evidence).
  const unrelatedHit = await runCheckedBrowser("pointer-unrelated", makePointerPlan(true), `<title>Unrelated</title>
<section role="region" aria-label="Share page"><button id="share">Share</button><button id="other">Other</button></section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
document.getElementById("other").addEventListener("click", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("other").focus(); });
</script>`);
  assert.equal(unrelatedHit.result.ok, true, JSON.stringify(unrelatedHit.result.errors));
  assert.equal(unrelatedHit.ok, false);
  assert.equal(unrelatedHit.check?.status, "failed");
  assert.match(unrelatedHit.check?.message ?? "", /did not hit the transition's activation control/);
});

test("shortcut, multiple activation steps, and destroyed execution context fail closed with explicit reasons (F1)", async () => {
  // 1. ShortcutStep performed the invoking transition.
  const shortcutPlan = structuredClone(dialogChecked) as JourneyPlan;
  const shortcutInvoke = shortcutPlan.operations[1] as TransitionPlanOperation;
  (shortcutInvoke.materializations![0] as { steps: unknown[] }).steps = [{
    id: "urn:step:shortcut-share", kind: "shortcut",
    extensions: { [playwrightShortcutExtension]: { keys: "Control+Shift+S" } }
  }];
  const shortcutRun = await runCheckedBrowser("shortcut-open", shortcutPlan, `<title>Shortcut</title>
<section role="region" aria-label="Share page"><button id="share">Share</button></section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
window.addEventListener("keydown", (e) => { if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "s") shareDialog.showModal(); });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("share").focus(); });
</script>`);
  assert.equal(shortcutRun.result.ok, true);
  assert.equal(shortcutRun.ok, false);
  assert.equal(shortcutRun.check?.status, "failed");
  assert.match(shortcutRun.check?.message ?? "", /performed by a shortcut/);

  // 2. Multiple ActivationSteps in one materialization fail closed as ambiguous.
  const multiActPlan = structuredClone(dialogChecked) as JourneyPlan;
  const multiInvoke = multiActPlan.operations[1] as TransitionPlanOperation;
  const origSteps = multiInvoke.materializations![0]!.steps;
  (multiInvoke.materializations![0] as { steps: unknown[] }).steps = [origSteps[0]!, origSteps[1]!, { ...origSteps[1]!, id: "urn:step:act-second" }];
  const multiActRun = await runCheckedBrowser("multi-activation", multiActPlan, `<title>Multi</title>
<section role="region" aria-label="Share page"><button id="share">Share</button></section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
let clicks = 0;
document.getElementById("share").addEventListener("click", () => { if (++clicks === 2) shareDialog.showModal(); });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("share").focus(); });
</script>`);
  assert.equal(multiActRun.result.ok, true);
  assert.equal(multiActRun.ok, false);
  assert.equal(multiActRun.check?.status, "failed");
  assert.match(multiActRun.check?.message ?? "", /multiple activation steps; activation target is ambiguous/);

  // 3. Full page navigation destroys the original execution context between activation and check.
  const afterNavFile = join(directory, "nav-after.html");
  await writeFile(afterNavFile, `<title>After Nav</title>
<section role="region" aria-label="Share page"><button id="share">Share</button></section>
<script>document.getElementById("share").focus();</script>`);
  const navRun = await runCheckedBrowser("nav-destroyed", dialogChecked, `<title>Before Nav</title>
<section role="region" aria-label="Share page"><button id="share">Share</button></section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
document.getElementById("share").addEventListener("click", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => { location.href = ${JSON.stringify(pathToFileURL(afterNavFile).href)}; });
</script>`);
  assert.equal(navRun.result.ok, true, JSON.stringify(navRun.result.errors));
  assert.equal(navRun.result.resourceDisposition.kind, "released");
  assert.equal(navRun.ok, false);
  assert.equal(navRun.check?.status, "failed");
  assert.match(navRun.check?.message ?? "", /execution context.*destroyed/);
});
