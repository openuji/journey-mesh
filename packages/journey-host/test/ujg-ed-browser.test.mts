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
import { defaultPlaywrightKeyboard, playwrightExecutor, playwrightShortcutExtension, type PlaywrightKeyboard } from "../../journey-executor-playwright/src/index.js";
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

async function runCheckedBrowser(
  name: string,
  plan: JourneyPlan,
  html: string,
  options: Readonly<{ selectModality?: typeof selectInputModality; keyboard?: PlaywrightKeyboard }> = {}
) {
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
    inputModes: [{ id: "mode", selectInputModality: options.selectModality ?? selectInputModality }],
    executor: playwrightExecutor({
      client, browser, executionObservers: [observer], assertionTimeoutMs: 1_500,
      ...(options.keyboard ? { keyboard: options.keyboard } : {})
    })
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
  // 1a. Retained keydown-only custom widget (no click): functional execution still succeeds,
  // while activation evidence fails closed as unknown because synchronous keydown focus movement
  // without a confirming click cannot be distinguished from a focus redirect before keyup.
  const insideKeydown = await runCheckedBrowser("focus-inside-keydown", dialogChecked, `<title>Inside Keydown</title>
<section role="region" aria-label="Share page"><div role="button" tabindex="0" id="share">Share <span tabindex="0" id="inner">options</span></div></section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
document.getElementById("share").addEventListener("keydown", (e) => { if (e.key === " ") { e.preventDefault(); shareDialog.showModal(); } });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("inner").focus(); });
</script>`);
  assert.equal(insideKeydown.result.ok, true, "Stage 6a functional execution must remain unchanged");
  assert.equal(insideKeydown.ok, false);
  assert.equal(insideKeydown.check?.status, "failed");
  assert.match(insideKeydown.check?.message ?? "", /keyboard activation target changed before keyup/);

  // 1b. WAI-ARIA Space-on-keyup custom widget: focus returns to a focusable descendant inside the activated control.
  const insideKeyup = await runCheckedBrowser("focus-inside-keyup", dialogChecked, `<title>Inside Keyup</title>
<section role="region" aria-label="Share page"><div role="button" tabindex="0" id="share">Share <span tabindex="0" id="inner">options</span></div></section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
const share = document.getElementById("share");
share.addEventListener("keydown", (e) => { if (e.key === " ") e.preventDefault(); });
share.addEventListener("keyup", (e) => { if (e.key === " ") shareDialog.showModal(); });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("inner").focus(); });
</script>`);
  assert.equal(insideKeyup.ok, true, JSON.stringify(insideKeyup.check));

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

  // 3a. Retained keydown-only aria-activedescendant widget (no click): functional execution succeeds,
  // check evidence conservatively reports unknown.
  const activeDescKeydown = await runCheckedBrowser("focus-activedesc-keydown", dialogChecked, `<title>ActiveDesc Keydown</title>
<section role="region" aria-label="Share page">
  <div id="combo" tabindex="0" aria-activedescendant="opt-share"><span role="button" id="opt-share">Share</span></div>
</section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
document.getElementById("combo").addEventListener("keydown", (e) => { if (e.key === " ") { e.preventDefault(); shareDialog.showModal(); } });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("combo").focus(); });
</script>`);
  assert.equal(activeDescKeydown.result.ok, true, "Stage 6a functional execution must remain unchanged");
  assert.equal(activeDescKeydown.ok, false);
  assert.equal(activeDescKeydown.check?.status, "failed");
  assert.match(activeDescKeydown.check?.message ?? "", /keyboard activation target changed before keyup/);

  // 3b. WAI-ARIA keyup aria-activedescendant widget: DOM event receiver (#combo) stays distinct from
  // accessibility-focused object (#opt-share) and verifies cleanly.
  const activeDescKeyup = await runCheckedBrowser("focus-activedesc-keyup", dialogChecked, `<title>ActiveDesc Keyup</title>
<section role="region" aria-label="Share page">
  <div id="combo" tabindex="0" aria-activedescendant="opt-share"><span role="button" id="opt-share">Share</span></div>
</section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
const combo = document.getElementById("combo");
combo.addEventListener("keydown", (e) => { if (e.key === " ") e.preventDefault(); });
combo.addEventListener("keyup", (e) => { if (e.key === " ") shareDialog.showModal(); });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); combo.focus(); });
</script>`);
  assert.equal(activeDescKeyup.ok, true, JSON.stringify(activeDescKeyup.check));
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

test("interaction sequence changes before keyup, mouseup, or click fail closed without false passes (B1)", async () => {
  const enterKeyboard: PlaywrightKeyboard = { ...defaultPlaywrightKeyboard, activation: "Enter" };

  // 1. Native <button> + Enter: click confirms #share before keyup lands inside the modal dialog -> passes.
  const enterNative = await runCheckedBrowser("b1-enter-native", dialogChecked, `<title>Enter Native</title>
<section role="region" aria-label="Share page"><button id="share">Share</button></section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
document.getElementById("share").addEventListener("click", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("share").focus(); });
</script>`, { keyboard: enterKeyboard });
  assert.equal(enterNative.ok, true, JSON.stringify(enterNative.check));

  // 2. Keyboard Space: keydown moves focus to #other which opens dialog on keyup; close restores #share -> fails closed.
  const kbKeyupShift = await runCheckedBrowser("b1-kb-keyup-shift", dialogChecked, `<title>KB Keyup Shift</title>
<section role="region" aria-label="Share page"><button id="share">Share</button><button id="other">Other</button></section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
document.getElementById("share").addEventListener("keydown", (e) => { e.preventDefault(); document.getElementById("other").focus(); });
document.getElementById("other").addEventListener("keyup", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("share").focus(); });
</script>`);
  assert.equal(kbKeyupShift.result.ok, true, JSON.stringify(kbKeyupShift.result.errors));
  assert.equal(kbKeyupShift.ok, false);
  assert.equal(kbKeyupShift.check?.status, "failed");
  assert.match(kbKeyupShift.check?.message ?? "", /keyboard activation target changed before keyup/);

  // 3. aria-activedescendant switches from opt-share to opt-other between keydown and keyup on same #combo -> fails closed.
  const activeDescShift = await runCheckedBrowser("b1-activedesc-shift", dialogChecked, `<title>ActiveDesc Shift</title>
<section role="region" aria-label="Share page">
  <div id="combo" tabindex="0" aria-activedescendant="opt-share">
    <span role="button" id="opt-share">Share</span>
    <span role="button" id="opt-other">Other</span>
  </div>
</section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
const combo = document.getElementById("combo");
combo.addEventListener("keydown", (e) => { if (e.key === " ") { e.preventDefault(); combo.setAttribute("aria-activedescendant", "opt-other"); } });
combo.addEventListener("keyup", (e) => { if (e.key === " ") shareDialog.showModal(); });
document.getElementById("close").addEventListener("click", () => {
  shareDialog.close();
  combo.setAttribute("aria-activedescendant", "opt-share");
  combo.focus();
});
</script>`);
  assert.equal(activeDescShift.result.ok, true, JSON.stringify(activeDescShift.result.errors));
  assert.equal(activeDescShift.ok, false);
  assert.equal(activeDescShift.check?.status, "failed");
  assert.match(activeDescShift.check?.message ?? "", /keyboard activation target changed before keyup/);

  // 4. Keyboard Enter: keydown moves focus to #other (no preventDefault), native click fires on #share (no handler),
  // then #other opens dialog on keyup; close restores #share -> fails closed before click confirms.
  const enterFocusShift = await runCheckedBrowser("b1-enter-focus-shift", dialogChecked, `<title>Enter Focus Shift</title>
<section role="region" aria-label="Share page"><button id="share">Share</button><button id="other">Other</button></section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
document.getElementById("share").addEventListener("keydown", () => { document.getElementById("other").focus(); });
document.getElementById("other").addEventListener("keyup", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("share").focus(); });
</script>`, { keyboard: enterKeyboard });
  assert.equal(enterFocusShift.result.ok, true, JSON.stringify(enterFocusShift.result.errors));
  assert.equal(enterFocusShift.ok, false);
  assert.equal(enterFocusShift.check?.status, "failed");
  assert.match(enterFocusShift.check?.message ?? "", /keyboard activation target changed (before|during) click/);

  // 5. Keyboard click redirect: keyup on #share triggers other.click() which opens dialog; close restores #share -> fails closed.
  const kbClickRedirect = await runCheckedBrowser("b1-kb-click-redirect", dialogChecked, `<title>KB Click Redirect</title>
<section role="region" aria-label="Share page"><div role="button" tabindex="0" id="share">Share</div><button id="other">Other</button></section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
const share = document.getElementById("share");
share.addEventListener("keydown", (e) => { if (e.key === " ") e.preventDefault(); });
share.addEventListener("keyup", (e) => { if (e.key === " ") document.getElementById("other").click(); });
document.getElementById("other").addEventListener("click", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); share.focus(); });
</script>`);
  assert.equal(kbClickRedirect.result.ok, true, JSON.stringify(kbClickRedirect.result.errors));
  assert.equal(kbClickRedirect.ok, false);
  assert.equal(kbClickRedirect.check?.status, "failed");
  assert.match(kbClickRedirect.check?.message ?? "", /keyboard activation target changed during click/);

  // Helper for pointer plans with activation step locator on #share.
  const pointerModality = { id: pointerInputModalityId };
  const makePointerPlan = (): JourneyPlan => {
    const cloned = structuredClone(dialogChecked) as JourneyPlan;
    const invoke = cloned.operations[1] as TransitionPlanOperation;
    const shareLocator = invoke.activation.bindings[0]!.locators[0]!;
    const close = cloned.operations[3] as TransitionPlanOperation;
    const closeLocator = close.activation.bindings[0]!.locators[0]!;
    const pointerProfile = { id: "urn:profile:pointer", modalities: [pointerModality] };
    (invoke.activation as { requiredInputModalityProfiles: unknown[] }).requiredInputModalityProfiles = [pointerProfile];
    (invoke as { materializations: unknown[] }).materializations = [{
      id: "urn:mat:b1-pointer-share", transitionId: invoke.transition.id, modality: pointerModality,
      steps: [
        { id: "move-share", kind: "move", moveKind: { id: pointAtMoveKindId, type: "move" }, locator: shareLocator },
        { id: "act-share", kind: "activation", locator: shareLocator }
      ]
    }];
    (close.activation as { requiredInputModalityProfiles: unknown[] }).requiredInputModalityProfiles = [pointerProfile];
    (close as { materializations: unknown[] }).materializations = [{
      id: "urn:mat:b1-pointer-close", transitionId: close.transition.id, modality: pointerModality,
      steps: [
        { id: "move-close", kind: "move", moveKind: { id: pointAtMoveKindId, type: "move" }, locator: closeLocator },
        { id: "act-close", kind: "activation", locator: closeLocator }
      ]
    }];
    return cloned;
  };

  // 6. Pointer mousedown hits #share, layout moves unrelated #other under pointer before mouseup;
  // #other opens dialog on mouseup and close restores #share -> fails closed.
  const ptrMouseupUnrelated = await runCheckedBrowser("b1-ptr-mouseup-other", makePointerPlan(), `<title>Ptr MouseUp Other</title>
<section role="region" aria-label="Share page" style="position:relative;width:120px;height:40px">
  <button id="share" style="position:absolute;inset:0">Share</button>
  <button id="other" hidden style="position:absolute;inset:0;z-index:2">Other</button>
</section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
const other = document.getElementById("other");
document.getElementById("share").addEventListener("mousedown", () => { other.hidden = false; });
other.addEventListener("mouseup", () => { other.hidden = true; shareDialog.showModal(); });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("share").focus(); });
</script>`);
  assert.equal(ptrMouseupUnrelated.result.ok, true, JSON.stringify(ptrMouseupUnrelated.result.errors));
  assert.equal(ptrMouseupUnrelated.ok, false);
  assert.equal(ptrMouseupUnrelated.check?.status, "failed");
  assert.match(ptrMouseupUnrelated.check?.message ?? "", /pointer activation target changed between mousedown and mouseup/);

  // 7. Pointer mousedown hits #share-1, layout shifts a second matching candidate #share-2 under pointer before mouseup;
  // #share-2 opens dialog on mouseup and close restores #share-1 -> fails closed.
  const ptrMouseupSecondCandidate = await runCheckedBrowser("b1-ptr-mouseup-second", makePointerPlan(), `<title>Ptr MouseUp Second</title>
<section role="region" aria-label="Share page" style="position:relative;width:120px;height:40px">
  <button id="share-1" style="position:absolute;inset:0">Share</button>
  <button id="share-2" hidden style="position:absolute;inset:0;z-index:2">Share</button>
</section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
const share2 = document.getElementById("share-2");
document.getElementById("share-1").addEventListener("mousedown", () => { share2.hidden = false; });
share2.addEventListener("mouseup", () => { share2.hidden = true; shareDialog.showModal(); });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("share-1").focus(); });
</script>`);
  assert.equal(ptrMouseupSecondCandidate.result.ok, true, JSON.stringify(ptrMouseupSecondCandidate.result.errors));
  assert.equal(ptrMouseupSecondCandidate.ok, false);
  assert.equal(ptrMouseupSecondCandidate.check?.status, "failed");
  assert.match(ptrMouseupSecondCandidate.check?.message ?? "", /pointer activation target changed between mousedown and mouseup/);

  // 8. Pointer mousedown and mouseup hit #share, mouseup redirects via other.click(); close restores #share -> fails closed.
  const ptrClickRedirect = await runCheckedBrowser("b1-ptr-click-redirect", makePointerPlan(), `<title>Ptr Click Redirect</title>
<section role="region" aria-label="Share page"><button id="share">Share</button><button id="other">Other</button></section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
document.getElementById("share").addEventListener("mouseup", () => { document.getElementById("other").click(); });
document.getElementById("other").addEventListener("click", () => shareDialog.showModal());
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); document.getElementById("share").focus(); });
</script>`);
  assert.equal(ptrClickRedirect.result.ok, true, JSON.stringify(ptrClickRedirect.result.errors));
  assert.equal(ptrClickRedirect.ok, false);
  assert.equal(ptrClickRedirect.check?.status, "failed");
  assert.match(ptrClickRedirect.check?.message ?? "", /pointer activation target changed during click/);

  // 9. DOM reparenting INTO the activation control during keydown cannot retrospectively forge evidence.
  const unlocatedKbPlan = (tabCount: number): JourneyPlan => {
    const cloned = structuredClone(dialogChecked) as JourneyPlan;
    const invoke = cloned.operations[1] as TransitionPlanOperation;
    const [moveStep, actStep] = invoke.materializations![0]!.steps;
    const moves = Array.from({ length: tabCount }, (_, index) => ({
      id: `${moveStep!.id}-${index}`, kind: "move" as const, moveKind: moveStep!.moveKind
    }));
    (invoke.materializations![0] as { steps: unknown[] }).steps = [...moves, { id: actStep!.id, kind: "activation" as const }];
    return cloned;
  };
  const reparentedIntoControl = await runCheckedBrowser("b1-reparent-into", unlocatedKbPlan(1), `<title>Reparent Into</title>
<section role="region" aria-label="Share page">
  <span tabindex="0" id="outsider">Outside</span>
  <div role="button" tabindex="0" id="share">Share</div>
</section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
const outsider = document.getElementById("outsider");
const share = document.getElementById("share");
outsider.addEventListener("keydown", (e) => { if (e.key === "Enter") { share.appendChild(outsider); outsider.focus(); } });
outsider.addEventListener("keyup", (e) => { if (e.key === "Enter") shareDialog.showModal(); });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); share.focus(); });
</script>`);
  assert.equal(reparentedIntoControl.result.ok, true, JSON.stringify(reparentedIntoControl.result.errors));
  assert.equal(reparentedIntoControl.ok, false);
  assert.equal(reparentedIntoControl.check?.status, "failed");
  assert.match(reparentedIntoControl.check?.message ?? "", /focused element at keyboard activation did not match/);

  // 10. DOM reparenting a focused descendant OUT OF the activation control during keyup cannot erase event-time evidence.
  const reparentedOutOfControl = await runCheckedBrowser("b1-reparent-out", unlocatedKbPlan(2), `<title>Reparent Out</title>
<section role="region" aria-label="Share page">
  <div role="button" tabindex="0" id="share">Share <span tabindex="0" id="inner">options</span></div>
  <div id="outside"></div>
</section>
<dialog aria-label="Share dialog" id="shareDialog"><button id="close">Close</button></dialog>
<script>
const inner = document.getElementById("inner");
const share = document.getElementById("share");
const outside = document.getElementById("outside");
inner.addEventListener("keydown", (e) => { if (e.key === "Enter") e.preventDefault(); });
inner.addEventListener("keyup", (e) => { if (e.key === "Enter") { outside.appendChild(inner); shareDialog.showModal(); } });
document.getElementById("close").addEventListener("click", () => { shareDialog.close(); share.focus(); });
</script>`);
  assert.equal(reparentedOutOfControl.result.ok, true, JSON.stringify(reparentedOutOfControl.result.errors));
  assert.equal(reparentedOutOfControl.ok, true, JSON.stringify(reparentedOutOfControl.check));
});
