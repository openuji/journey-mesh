// The model, the host, the Playwright provider and a real page together: the files-menu journey of the model is
// prepared from a page that shows which files there are and which options the menu of a file offers, the document that
// preparation publishes is the one regression execution performs, and nothing is read from the page then. Set
// JOURNEY_MESH_CHROMIUM to use an installed Chromium executable. The same model with two files, two layouts, a rename that
// is verified in a store, and the ways in which the dialog is left and returned from are in `materialise-files-browser.test.mts`.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse, stringify } from "yaml";
import { materialiseSuite, runSuite, validateSuite } from "../src/index.js";
import type { MaterialisationRecord } from "../src/materialisation/record.js";
import { renameSelect } from "../../model-ujg/test/support/files-page.js";
import { localFileClient } from "./support/local-file-client.js";

const packages = fileURLToPath(new URL("../../", import.meta.url));
const model = join(packages, "model-ujg/test/fixtures/ed/executable/files-menu.yamlld");

/**
 * A list of files, one of which has a menu of options that opens at its first option, and a dialog that its Rename option
 * opens. That option declares the entry of the dialog that it selects in `data-entry`, unless `entry` is null.
 */
const page = (opensAt = 0, files = ["report", "notes"], options = ["Open", "Share", "Rename", "Delete"], entry: string | null = "rename") => `<title>Files</title>
<ul role="list" aria-label="Files" style="min-height: 20px">
  ${files.map((name) => name === "notes" ? `<li role="listitem" aria-label="notes" data-file-id="notes" tabindex="0">
    <button id="actions" aria-label="File actions" aria-haspopup="menu">…</button>
    <div role="menu" aria-label="Options" id="menu" hidden>${options.map((item, index) => `<div role="menuitem" tabindex="${index ? -1 : 0}"${item === "Rename" && entry !== null ? ` data-entry="${entry}"` : ""}>${item}</div>`).join("")}</div>
  </li>` : `<li role="listitem" aria-label="${name}" data-file-id="${name}" tabindex="0"></li>`).join("\n  ")}
</ul>
<div role="dialog" aria-modal="true" aria-label="Rename file" id="dialog" hidden><input aria-label="Name"><button id="save">Save</button><button id="cancel">Cancel</button></div>
<script>
  const items = [...(window.menu?.children ?? [])], rename = items.find((item) => item.textContent === "Rename");
  const open = () => { menu.hidden = false; dialog.hidden = true; items[${opensAt}]?.focus(); };
  const close = () => { dialog.hidden = true; menu.hidden = false; rename.focus(); };
  window.actions?.addEventListener("click", open);
  items.forEach((item) => item.addEventListener("keydown", (event) => {
    const next = items[items.indexOf(item) + 1];
    if (event.key === "ArrowDown" && next) next.focus();
    if (event.key === "Enter" && item === rename) { menu.hidden = true; dialog.hidden = false; dialog.querySelector("input").focus(); }
  }));
  save.addEventListener("click", close);
  cancel.addEventListener("click", close);
</script>`;

async function suite(t: TestContext, html = page(), settings: Record<string, unknown> = { entryBindingAttribute: "data-entry" }) {
  const directory = await mkdtemp(join(tmpdir(), "materialise-files-menu-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = join(directory, "suite.yaml");
  await writeFile(join(directory, "client.mjs"), localFileClient(import.meta.resolve("@journey-mesh/platform-web")));
  await writeFile(join(directory, "files.html"), html);
  await copyFile(model, join(directory, "files-menu.yamlld"));
  await writeFile(config, stringify({
    kind: "suite",
    model: { use: join(packages, "model-ujg/src/plugin.ts"), options: { readingOrder: ["urn:t:option-border"] } },
    modalitySelectors: { keyboard: { use: join(packages, "modality-selectors/src/plugin.ts"), options: { preset: "keyboard-only", fallbackModalities: ["observability:pointer"] } } },
    executors: { web: {
      use: join(packages, "executor-playwright/src/plugin.ts"), client: { use: "./client.mjs", options: { url: pathToFileURL(join(directory, "files.html")).href } },
      options: {
        assertionTimeoutMs: 1_000, ...settings,
        ...(process.env.JOURNEY_MESH_CHROMIUM ? { launchOptions: { executablePath: process.env.JOURNEY_MESH_CHROMIUM } } : {})
      }
    } },
    tests: { rename: {
      journeys: [{
        id: "files", source: "./files-menu.yamlld", select: "urn:scenario:rename", resolver: { use: "scenario", options: { members: { "urn:collection:files": "urn:locator:notes-file" }, select: renameSelect } }, executor: "web"
      }],
      inputModes: [{ id: "keyboard", journeys: { files: "keyboard" } }],
      materialisation: "./generated/rename.ujg.yamlld"
    } }
  }));
  const generated = join(directory, "generated");
  return {
    config,
    async materialise() {
      const { tests: [outcome], errors } = await materialiseSuite(config);
      assert.deepEqual(errors, []);
      return outcome!;
    },
    async record(): Promise<MaterialisationRecord> {
      const [name, ...others] = (await readdir(generated)).filter((file) => file.endsWith(".json"));
      assert.deepEqual(others, []);
      return JSON.parse(await readFile(join(generated, name!), "utf8"));
    },
    document: async () => parse(await readFile(join(generated, "rename.ujg.yamlld"), "utf8")) as { nodes: Record<string, unknown>[] }
  };
}

test("the files of a page and the options of its menu are read while the model's journey is prepared, and the document is performed from what was recorded", async (t) => {
  const { config, materialise, record, document } = await suite(t);
  const prepared = await materialise();
  assert.ok(prepared.kind === "materialised", JSON.stringify(prepared));
  assert.deepEqual(prepared.failures, []);

  const { path: [item] } = await record();
  const representation = item!.representation as { recognition: { collection: string; members: { key: string }[] }[]; structure: { selections: { source: { member: string }; selector: string; entries: string[] }[] } };
  assert.deepEqual(representation.structure.selections.map(({ source, selector, entries }) => [source.member, selector, entries]), [["urn:locator:rename", "urn:selector:rename", ["urn:e:rename"]]],
    "the entry was established from the value the option declares, before the movement that takes it");
  assert.deepEqual(representation.recognition.map(({ collection, members }) => [collection, members.map(({ key }) => key)]),
    [["urn:collection:files", ["report", "urn:locator:notes-file"]], ["urn:collection:options", ["Open", "Share", "urn:locator:rename", "Delete"]]], "a member is keyed by the locator the model declares for it, or else by its name");

  // The movements between members of a collection are the ways of the members they are between.
  const { nodes } = await document();
  const ways = nodes.filter((node) => node.materializationTransition !== undefined && node.type === "TransitionMaterialization");
  const between = ways.filter((node) => node.materializationTransition === "urn:t:option-border").map((node) => [node.materializationSourceLocator, node.materializationDestinationLocator]);
  assert.equal(new Set(between.flat()).size, 3, "Open to Share, and Share to Rename, share the member that one ends at and the other begins at");
  assert.deepEqual(ways.filter((node) => node.materializationTransition === "urn:t:open-options").map((node) => [node.materializationSourceLocator, node.materializationDestinationLocator]), [["urn:locator:notes-file", "urn:locator:notes-file"]]);

  assert.deepEqual(await validateSuite(config), { tests: ["rename"] });
  const { ok, errors } = await runSuite(config);
  assert.deepEqual(errors, []);
  assert.equal(ok, true, "performed on the page, with nothing to read it with");
});

test("a menu that does not open at the item a user is meant to arrive at fails the movement that opened it, and publishes nothing", async (t) => {
  const { materialise } = await suite(t, page(1));
  const prepared = await materialise();
  assert.ok(prepared.kind === "failed", JSON.stringify(prepared));
  assert.match(prepared.error.message, /^Open options \(urn:t:open-options\): the intended way did not end where a user is meant to arrive \(focus is at Share, but a user is meant to arrive at Open\), and no other led on: the application may have changed/);
  assert.equal(existsSync(prepared.path), false);
});

test("a menu that shows no option is recognized empty, which contradicts an arrival at one, and a page that shows no file is not recognized empty", async (t) => {
  const { materialise } = await suite(t, page(0, undefined, []));
  const empty = await materialise();
  assert.ok(empty.kind === "failed", JSON.stringify(empty));
  assert.match(empty.error.message, /urn:collection:options .* was recognized empty, which contradicts the arrival at one of its members/);

  const { materialise: materialiseNone } = await suite(t, page(0, []));
  const none = await materialiseNone();
  assert.ok(none.kind === "failed", JSON.stringify(none));
  assert.match(none.error.message, /Journey files: no member of urn:collection:files is on the page, and nothing on it says that there are none/);
});

test("the entry that the option declares is the one that is selected, and a value that no EntryBinding declares, or none at all, is not guessed at", async (t) => {
  const { materialise, record, config } = await suite(t, page(0, undefined, undefined, "rename-bulk"));
  assert.ok((await materialise()).kind === "materialised");
  const { path: [item] } = await record();
  assert.deepEqual((item!.representation as { structure: { selections: { entries: string[] }[] } }).structure.selections.map(({ entries }) => entries), [["urn:e:rename-bulk"]]);
  assert.equal((await runSuite(config)).ok, true);

  for (const [html, settings, message] of [
    [page(0, undefined, undefined, "elsewhere"), undefined, /elsewhere is the EntryBinding of no entry that urn:selector:rename may select/],
    [page(0, undefined, undefined, null), undefined, /Journey files: the object it is invoked on has no data-entry for the entry that urn:selector:rename selects/],
    [page(), {}, /Journey files: no attribute is configured to read the entry that urn:selector:rename selects from/]
  ] as const) {
    const failed = await (await suite(t, html, settings)).materialise();
    assert.ok(failed.kind === "failed", JSON.stringify(failed));
    assert.match(failed.error.message, message);
    assert.equal(existsSync(failed.path), false);
  }
});
