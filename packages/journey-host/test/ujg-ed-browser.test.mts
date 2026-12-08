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
import { entryOpeningOf, type JourneyPlan, type TransitionPlanOperation } from "@openuji/journey-execution-model";
import { runJourney, type RunResult } from "@openuji/journey-runner";
import type { Browser } from "playwright";
import { playwrightExecutor } from "../../journey-executor-playwright/src/index.js";
import { journeyMeshPlugin } from "../../journey-model-ujg/src/plugin.js";
import { journeyMeshPlugin as websiteExtension } from "./fixtures/ujg-website-extension.js";

const { chromium } = createRequire(new URL("../../journey-executor-playwright/package.json", import.meta.url))("playwright") as typeof import("playwright");
const fixture = (name: string) => fileURLToPath(new URL(`../../journey-model-ujg/test/fixtures/ed/executable/${name}`, import.meta.url));

let browser: Browser;
let directory: string;
let header: JourneyPlan;
let website: JourneyPlan;
let dialog: JourneyPlan;
before(async () => {
  browser = await chromium.launch({ headless: true, ...(process.env.JOURNEY_MESH_CHROMIUM ? { executablePath: process.env.JOURNEY_MESH_CHROMIUM } : {}) });
  directory = await mkdtemp(join(tmpdir(), "ujg-ed-browser-"));
  const compiler = await journeyMeshPlugin.create(undefined, {} as never, { extensions: { test: await websiteExtension.create(undefined, {} as never) } });
  header = await compiler.compile(fixture("header.yamlld"), "urn:scenario:browse", { resolver: { use: "test/open-category" } });
  website = await compiler.compile(fixture("website.yamlld"), "urn:scenario:website");
  dialog = await compiler.compile(fixture("dialog.yamlld"), "urn:scenario:share");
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
