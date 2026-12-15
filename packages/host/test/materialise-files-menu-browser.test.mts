// The model, the host, the Playwright provider and a real page together: the files-menu journey of the model is
// prepared from a page that shows which files there are and which options the menu of a file offers, the document that
// preparation publishes is the one regression execution performs, and nothing is read from the page then. Set
// JOURNEY_MESH_CHROMIUM to use an installed Chromium executable. The dialog is left by saving, by cancelling with the pointer
// and by Escape, and where it returns to is verified inside the file whose option opened it.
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

/** What a suite is asked to do besides preparing the rename: another outcome of the dialog, another input mode, and what is checked at its return. */
type Variant = Readonly<{ scenario?: string; mode?: "keyboard" | "pointer"; shortcuts?: boolean; checkFocus?: boolean }>;

async function suite(t: TestContext, html = page(), settings: Record<string, unknown> = { entryBindingAttribute: "data-entry" }, { scenario = "urn:scenario:rename", mode = "keyboard", shortcuts = false, checkFocus = false }: Variant = {}) {
  const directory = await mkdtemp(join(tmpdir(), "materialise-files-menu-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = join(directory, "suite.yaml");
  await writeFile(join(directory, "client.mjs"), localFileClient(import.meta.resolve("@journey-mesh/platform-web")));
  await writeFile(join(directory, "files.html"), html);
  await copyFile(model, join(directory, "files-menu.yamlld"));
  await writeFile(config, stringify({
    kind: "suite",
    model: { use: join(packages, "model-ujg/src/plugin.ts"), options: { readingOrder: ["urn:t:option-border"] }, ...(checkFocus ? { extensions: [{ id: "focus", use: join(packages, "focus/src/extension.ts") }] } : {}) },
    modalitySelectors: {
      keyboard: { use: join(packages, "modality-selectors/src/plugin.ts"), options: { preset: "keyboard-only", fallbackModalities: ["observability:pointer"] } },
      pointer: { use: join(packages, "modality-selectors/src/plugin.ts"), options: { id: "pointer", modalityPreference: ["observability:pointer"] } }
    },
    executors: { web: {
      use: join(packages, "executor-playwright/src/plugin.ts"), client: { use: "./client.mjs", options: { url: pathToFileURL(join(directory, "files.html")).href } },
      ...(checkFocus ? { observers: [{ use: join(packages, "focus/src/observer.ts") }] } : {}),
      options: {
        assertionTimeoutMs: 1_000, ...settings,
        // Only the policy says that a user is meant to take a movement by the shortcut that an object exposes.
        ...(shortcuts ? { materialisation: { options: { shortcuts: [{ role: "button", name: "Cancel" }] } } } : {}),
        ...(process.env.JOURNEY_MESH_CHROMIUM ? { launchOptions: { executablePath: process.env.JOURNEY_MESH_CHROMIUM } } : {})
      }
    } },
    tests: { rename: {
      journeys: [{
        id: "files", source: "./files-menu.yamlld", select: scenario, resolver: { use: "scenario", options: { members: { "urn:collection:files": "urn:locator:notes-file" } } }, executor: "web",
        ...(checkFocus ? { checks: ["focus/restore"] } : {})
      }],
      inputModes: [{ id: mode, journeys: { files: mode } }],
      materialisation: "./generated/rename.ujg.yamlld"
    } }
  }));
  const generated = join(directory, "generated");
  return {
    config,
    /** Another application than the one that was prepared against, for the identical generated document. */
    app: (replacement: string) => writeFile(join(directory, "files.html"), replacement),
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

/** What the dialog does when a user presses Escape, and which file's menu it returns to when it closes. */
type Behaviour = Readonly<{ escape?: "works" | "ignored" | "unadvertised"; returnsTo?: "source" | "other" | "focus-elsewhere"; menus?: readonly string[] }>;

/**
 * Two files, whose menus are of the same options, and a dialog that the Rename option of either one opens. The dialog
 * returns to the menu it was opened from, unless `returnsTo` says that it does not: it opens the menu of the other file,
 * or it shows both and puts focus in the other one, where Rename is as visible and as focused as in the right one. A file
 * has a menu only if `menus` names it: a pointer chooses the object it points at by what finds it, and what finds
 * the button of one menu finds the button of the other.
 */
const twoFiles = ({ escape = "works", returnsTo = "source", menus = ["report", "notes"] }: Behaviour = {}) => `<title>Files</title>
<ul role="list" aria-label="Files">
${["report", "notes"].map((name) => `  <li role="listitem" aria-label="${name}" data-file-id="${name}" tabindex="0">${menus.includes(name) ? `
    <button aria-label="File actions" aria-haspopup="menu">…</button>
    <div role="menu" aria-label="Options" hidden>${["Open", "Share", "Rename", "Delete"].map((item, index) => `<button role="menuitem" tabindex="${index ? -1 : 0}"${item === "Rename" ? ' data-entry="rename"' : ""}>${item}</button>`).join("")}</div>
  ` : ""}</li>`).join("\n")}
</ul>
<div role="dialog" aria-modal="true" aria-label="Rename file" id="dialog" hidden><input aria-label="Name"><button id="save">Save</button><button id="cancel"${escape === "unadvertised" ? "" : ' aria-keyshortcuts="Escape"'}>Cancel</button></div>
<script>
  const rows = [...document.querySelectorAll("[data-file-id]")].filter((row) => row.querySelector("[role=menu]")), menuOf = (row) => row.querySelector("[role=menu]");
  const renameOf = (row) => [...menuOf(row).children].find((item) => item.textContent === "Rename");
  let source;
  const show = (row, item) => { menuOf(row).hidden = false; item.focus(); };
  const choose = (row) => { source = row; menuOf(row).hidden = true; dialog.hidden = false; dialog.querySelector("input").focus(); };
  const close = () => {
    dialog.hidden = true;
    const other = rows.find((row) => row !== source);
    if (${returnsTo === "other"}) return show(other, renameOf(other));
    show(source, renameOf(source));
    if (${returnsTo === "focus-elsewhere"}) show(other, renameOf(other));
  };
  for (const row of rows) {
    const items = [...menuOf(row).children];
    row.querySelector("button").addEventListener("click", () => show(row, items[0]));
    renameOf(row).addEventListener("click", () => choose(row));
    items.forEach((item) => item.addEventListener("keydown", (event) => {
      const next = items[items.indexOf(item) + 1];
      if (event.key === "ArrowDown" && next) next.focus();
    }));
  }
  save.addEventListener("click", close);
  cancel.addEventListener("click", close);
  ${escape === "works" ? 'dialog.addEventListener("keydown", (event) => { if (event.key === "Escape") close(); });' : ""}
</script>`;

/** Every message that a run record holds, for the failure of a test to say what failed. */
const messages = (value: unknown): string[] => value && typeof value === "object"
  ? Object.entries(value).flatMap(([key, item]) => key === "message" && typeof item === "string" ? [item] : messages(item)) : [];

const withShortcutSteps = (nodes: Record<string, unknown>[]) => nodes.filter((node) => node.type === "ShortcutStep");

test("the dialog is left by saving, by cancelling with the pointer and by Escape, and each returns to the Rename of the file that opened it", async (t) => {
  for (const [label, variant, shortcut] of [
    ["save", { scenario: "urn:scenario:rename" }, false],
    ["cancel by pointer", { scenario: "urn:scenario:cancel", mode: "pointer" }, false],
    ["cancel by Escape", { scenario: "urn:scenario:cancel", shortcuts: true }, true]
  ] as const) {
    const { config, materialise, document } = await suite(t, twoFiles({ menus: "mode" in variant ? ["notes"] : ["report", "notes"] }), undefined, { ...variant, checkFocus: true });
    const prepared = await materialise();
    assert.ok(prepared.kind === "materialised", `${label}: ${JSON.stringify(prepared)}`);
    assert.deepEqual(prepared.failures, [], label);
    const { nodes } = await document();
    // Only a shortcut that the configuration names is taken, and the one that was is the shortcut the page exposes.
    assert.equal(withShortcutSteps(nodes).length, shortcut ? 1 : 0, label);
    const run = await runSuite(config);
    assert.deepEqual(run.errors, [], label);
    assert.equal(run.ok, true, `${label}: performed with the focus returning to Rename in the notes file, and checked there ${messages(run)}`);
    assert.match(JSON.stringify(run), /Focus returns after /, `${label}: the return was checked`);
  }
});

test("a dialog that returns to the Rename of another file fails the identical document, though a Rename is visible and focused", async (t) => {
  const { config, materialise, app } = await suite(t, twoFiles(), undefined, { checkFocus: true });
  assert.ok((await materialise()).kind === "materialised");
  assert.equal((await runSuite(config)).ok, true);
  for (const [returnsTo, message] of [
    // The Rename that is visible is the other file's: what is expected at the notes file's is not there, though a locator without the file would find one.
    ["other", /Expected locator count 1; last value: count:0/],
    ["focus-elsewhere", /Focus did not return to the control that performed Rename/]
  ] as const) {
    await app(twoFiles({ returnsTo }));
    const run = await runSuite(config);
    assert.equal(run.ok, false, returnsTo);
    assert.match(messages(run).join("\n"), message, returnsTo);
  }
  await app(twoFiles());
  assert.equal((await runSuite(config)).ok, true, "and the application once corrected passes the same bytes, without preparing again");
});

test("a shortcut that the configuration names is a canonical way like any other: an object that exposes none is unknown, and one that is ignored is no ground to continue by pointer", async (t) => {
  const unadvertised = await suite(t, twoFiles({ escape: "unadvertised" }), undefined, { scenario: "urn:scenario:cancel", shortcuts: true });
  const unknown = await unadvertised.materialise();
  assert.ok(unknown.kind === "failed", JSON.stringify(unknown));
  assert.match(unknown.error.message, /Cancel \(urn:t:cancel\): the intended way is not known: button "Cancel" is configured to be taken by its shortcut, and it exposes none/);
  assert.equal(existsSync(unknown.path), false);

  // Input was sent, and nothing says that the dialog is still there to continue from, so the pointer that the selector permits is not taken.
  const { config, materialise, app, document } = await suite(t, twoFiles({ escape: "ignored" }), undefined, { scenario: "urn:scenario:cancel", shortcuts: true });
  const stopped = await materialise();
  assert.ok(stopped.kind === "failed", JSON.stringify(stopped));
  assert.match(stopped.error.message, /Cancel \(urn:t:cancel\): it was performed, but what follows was not observed/);
  assert.equal(existsSync(stopped.path), false);

  await app(twoFiles());
  const prepared = await materialise();
  assert.ok(prepared.kind === "materialised", JSON.stringify(prepared));
  assert.deepEqual(prepared.failures, []);
  assert.equal(withShortcutSteps((await document()).nodes).length, 1, "the shortcut that the page exposes is the step");
  assert.equal((await runSuite(config)).ok, true);
});
