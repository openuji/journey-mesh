// An editor's-draft CompositionTransition against a real local page in Chromium: the sticky header opens a body
// category through its keyboard materialization while the header and the footer stay. A page that shows the wrong
// body, or loses the header, fails. Set JOURNEY_MESH_CHROMIUM to use an installed Chromium executable.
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

const { chromium } = createRequire(new URL("../../journey-executor-playwright/package.json", import.meta.url))("playwright") as typeof import("playwright");
const fixture = fileURLToPath(new URL("../../journey-model-ujg/test/fixtures/ed/executable/header.yamlld", import.meta.url));

let browser: Browser;
let directory: string;
let plan: JourneyPlan;
before(async () => {
  browser = await chromium.launch({ headless: true, ...(process.env.JOURNEY_MESH_CHROMIUM ? { executablePath: process.env.JOURNEY_MESH_CHROMIUM } : {}) });
  directory = await mkdtemp(join(tmpdir(), "ujg-ed-browser-"));
  const compiler = await journeyMeshPlugin.create(await journeyMeshPlugin.parse({ executionChoices: [{ step: "urn:step:browse", edge: "urn:ct:open-category" }] }, {} as never), {} as never);
  plan = await compiler.compile(fixture, "urn:scenario:browse");
});
after(async () => {
  await browser?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

const page = (onOpen: string) => `<title>Site</title>
<section role="region" aria-label="Header navigation" id="header"><button id="open">Open category</button> <button>Back to overview</button></section>
<section role="region" aria-label="Overview" id="overview"><p>All categories</p></section>
<section role="region" aria-label="Category" id="category" hidden><p>One category</p></section>
<section role="region" aria-label="Footer"><p>Imprint</p></section>
<script>document.getElementById("open").addEventListener("click", () => { ${onOpen} });</script>`;

function selectInputModality(operation: TransitionPlanOperation) {
  const inputModalityProfile = operation.activation.requiredInputModalityProfiles[0]!;
  const modality = inputModalityProfile.modalities[0]!;
  const materialization = (operation.materializations ?? []).find((item) => item.modality.id === modality.id);
  return { inputModeId: "keyboard", inputModalityProfile, modality, ...(materialization ? { materialization } : {}) };
}

/** The Graph node of the operation that failed. */
const failedAt = (result: RunResult) =>
  result.evidence.executions[0]!.operations.find((operation) => operation.outcome.kind === "failed")?.source?.references?.graphNodeId;

async function run(name: string, onOpen: string) {
  const file = join(directory, `${name}.html`);
  await writeFile(file, page(onOpen));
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
  const { result, opened } = await run("correct", "overview.hidden = true; category.hidden = false;");
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(opened, ["site.page"]);
});

test("a page that keeps the wrong body fails at the destination check", async () => {
  const { result } = await run("wrong-target", "");
  assert.equal(result.ok, false);
  assert.equal(failedAt(result), "urn:state:category");
});

test("a page that loses the retained header fails at the retention check", async () => {
  const { result } = await run("lost-header", "overview.hidden = true; category.hidden = false; header.hidden = true;");
  assert.equal(result.ok, false);
  assert.equal(failedAt(result), "urn:state:header");
});
