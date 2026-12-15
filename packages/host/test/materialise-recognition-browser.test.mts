// The members of a menu that belongs to one row of a list are read from a real page while a path is prepared, and the
// document is then performed from what was recorded, with no provider to ask. Set JOURNEY_MESH_CHROMIUM to use an
// installed Chromium executable.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stringify } from "yaml";
import { materialiseSuite, runSuite, validateSuite } from "../src/index.js";
import type { MaterialisationRecord } from "../src/materialisation/record.js";
import { linearJourney } from "./support/linear-journey.js";

const packages = fileURLToPath(new URL("../../", import.meta.url));
const files = "urn:collection:files", options = "urn:collection:options";
const row = { id: "urn:locator:row", role: "listitem" }, notes = { id: "urn:locator:notes", role: "listitem", accessibleName: "notes" };
const notesFile = { id: "urn:locator:notes-file", css: '[data-file-id="notes"]' };

const source = linearJourney(
  [{ role: "region", name: "Files" }, { role: "menu", name: "File actions" }, { role: "dialog", name: "Rename file" }],
  [{ role: "button", name: "Actions" }, { role: "menuitem", name: "Rename" }]
);
/** After the first State the files are needed, and after the menu opened the options of that file's menu, which are looked for inside its row. */
const needs = [
  { collection: files, before: 1, recognition: { members: [row], qualifiers: [notesFile] } },
  { collection: options, before: 3, arrival: true, recognition: { within: [notes], members: [{ id: "urn:locator:option", role: "menuitem", within: [notes] }] } }
];

/** Where the menu of the row opens, and which item holds focus when it does. */
const page = (focus: string) => `<title>Files</title>
<section role="region" aria-label="Files"><ul aria-label="File list">
  <li role="listitem" aria-label="report"></li>
  <li role="listitem" aria-label="notes" data-file-id="notes"><button id="actions" aria-haspopup="menu">Actions</button>
    <div role="menu" aria-label="File actions" id="menu" hidden>${["Open", "Share", "Rename"].map((name, index) => `<div role="menuitem" tabindex="${index ? -1 : 0}">${name}</div>`).join("")}</div></li>
</ul></section>
<div role="dialog" aria-modal="true" aria-label="Rename file" id="dialog" hidden><input aria-label="Name"></div>
<script>
  const items = [...menu.children];
  actions.addEventListener("click", () => { menu.hidden = false; ${focus} });
  items.forEach((item) => item.addEventListener("keydown", (event) => {
    const next = items[items.indexOf(item) + 1];
    if (event.key === "ArrowDown" && next) next.focus();
    if (event.key === "Enter" && item === items[2]) { menu.hidden = true; dialog.hidden = false; dialog.querySelector("input").focus(); }
  }));
  items[2].addEventListener("click", () => { menu.hidden = true; dialog.hidden = false; });
</script>`;

const client = `
import { webClientContract } from ${JSON.stringify(import.meta.resolve("@journey-mesh/platform-web"))};
export const journeyMeshPlugin = {
  kind: "client", clientContract: webClientContract, parse: (options) => options, structureInputs: () => ({}),
  create: ({ url }) => ({ name: "local-file", resolveEntry: () => ({ kind: "url", url }), resolveTransitionValue: () => undefined })
};`;

async function suite(t: TestContext, focus = "items[0].focus();") {
  const directory = await mkdtemp(join(tmpdir(), "materialise-recognition-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const html = join(directory, "files.html"), config = join(directory, "suite.yaml");
  await writeFile(join(directory, "source.ujg.jsonld"), JSON.stringify(source));
  await writeFile(join(directory, "client.mjs"), client);
  await writeFile(html, page(focus));
  await writeFile(config, stringify({
    kind: "suite", model: { use: join(packages, "host/test/fixtures/frontier-model.mjs"), options: { needs } },
    modalitySelectors: { keyboard: { use: join(packages, "modality-selectors/src/plugin.ts"), options: { preset: "keyboard-only", fallbackModalities: ["observability:pointer"] } } },
    executors: { web: {
      use: join(packages, "executor-playwright/src/plugin.ts"), client: { use: "./client.mjs", options: { url: pathToFileURL(html).href } },
      options: { assertionTimeoutMs: 1_000, ...(process.env.JOURNEY_MESH_CHROMIUM ? { launchOptions: { executablePath: process.env.JOURNEY_MESH_CHROMIUM } } : {}) }
    } },
    tests: { rename: {
      journeys: [{ id: "files", source: "./source.ujg.jsonld", select: "urn:scenario:linear", executor: "web" }], inputModes: [{ id: "keyboard", journeys: { files: "keyboard" } }],
      materialisation: "./generated/rename.ujg.yamlld"
    } }
  }));
  return {
    config,
    async materialise() {
      const { tests: [outcome], errors } = await materialiseSuite(config);
      assert.deepEqual(errors, []);
      return outcome!;
    },
    async record(): Promise<MaterialisationRecord> {
      const [name, ...others] = (await readdir(join(directory, "generated"))).filter((file) => file.endsWith(".json"));
      assert.deepEqual(others, []);
      return JSON.parse(await readFile(join(directory, "generated", name!), "utf8"));
    }
  };
}

const exact = { "accessible-name-exact": "true" };

test("the members of a menu inside a row are read after it opened, and the document is performed from what was recorded", async (t) => {
  const { config, materialise, record } = await suite(t);
  const generated = await materialise();
  assert.ok(generated.kind === "materialised", JSON.stringify(generated));
  assert.deepEqual(generated.failures, []);

  const { path: [item], inputModes: [mode] } = await record();
  assert.deepEqual(item!.representation, {
    [files]: { members: [
      { locator: { role: "listitem", accessibleName: "report", features: exact }, matches: { [notesFile.id]: false } },
      { locator: { declared: notesFile.id }, matches: { [notesFile.id]: true } }
    ], complete: true },
    [options]: { members: ["Open", "Share", "Rename"].map((accessibleName) => ({ locator: { role: "menuitem", accessibleName, features: exact }, matches: {} })), complete: true, intended: 0 }
  });
  assert.equal(mode!.mismatches, undefined);

  assert.deepEqual(await validateSuite(config), { tests: ["rename"] });
  const { ok, errors } = await runSuite(config);
  assert.deepEqual(errors, []);
  assert.equal(ok, true, "performed on the page, with nothing to read it with");
});

test("an app that does not move focus where a user is meant to arrive is recorded as such, and the arrival stays what is intended", async (t) => {
  const { materialise, record } = await suite(t, "items[1].focus();");
  const generated = await materialise();
  assert.ok(generated.kind === "materialised", JSON.stringify(generated));
  const { path: [item], inputModes: [mode] } = await record();
  assert.deepEqual(mode!.mismatches, [{ journey: "files", message: "focus is at member 1, but a user is meant to arrive at 0" }]);
  assert.equal((item!.representation as Record<string, { intended: number }>)[options]!.intended, 0);
});
