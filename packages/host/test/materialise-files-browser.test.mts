// The files-menu model, the host, the Playwright provider and an application that stores what a rename does, together: two
// files, two layouts, a rename that is saved and verified in the store, a dialog that is cancelled by the pointer and by
// Escape, and the return to the exact file whose menu opened it. What preparation published is what every run performs,
// whatever the application does then, and nothing is read from the page while it is performed. Set JOURNEY_MESH_CHROMIUM
// to use an installed Chromium executable.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";
import { materialiseSuite, runSuite } from "../src/index.js";
import type { MaterialisationRecord } from "../src/materialisation/record.js";
import { renameSelect } from "../../model-ujg/test/support/files-page.js";
import { filesClient, filesEnvironment, serveFiles, type Behaviour, type FilesApp, type Layout } from "./support/files-app.js";

const packages = fileURLToPath(new URL("../../", import.meta.url));
const model = join(packages, "model-ujg/test/fixtures/ed/executable/files-menu.yamlld");
const renamed = "renamed.txt";

/** What a suite performs: how the dialog is left, through which input mode, which files in turn, and what is checked when it closes. */
type Variant = Readonly<{ scenario?: "save" | "cancel"; mode?: "keyboard" | "pointer"; shortcuts?: boolean; checkFocus?: boolean; files?: readonly string[] }>;

async function suite(t: TestContext, app: FilesApp, { scenario = "save", mode = "keyboard", shortcuts = false, checkFocus = false, files = ["notes"] }: Variant = {}) {
  const directory = await mkdtemp(join(tmpdir(), "materialise-files-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = join(directory, "suite.yaml");
  await writeFile(join(directory, "client.mjs"), filesClient(import.meta.resolve("@journey-mesh/platform-web")));
  await writeFile(join(directory, "environment.mjs"), filesEnvironment());
  await copyFile(model, join(directory, "files-menu.yamlld"));
  await writeFile(config, stringify({
    kind: "suite",
    model: { use: join(packages, "model-ujg/src/plugin.ts"), options: { readingOrder: ["urn:t:option-border"] }, ...(checkFocus ? { extensions: [{ id: "focus", use: join(packages, "focus/src/extension.ts") }] } : {}) },
    modalitySelectors: {
      keyboard: { use: join(packages, "modality-selectors/src/plugin.ts"), options: { preset: "keyboard-only", fallbackModalities: ["observability:pointer"] } },
      pointer: { use: join(packages, "modality-selectors/src/plugin.ts"), options: { id: "pointer", modalityPreference: ["observability:pointer"] } }
    },
    executors: { web: {
      use: join(packages, "executor-playwright/src/plugin.ts"), client: { use: "./client.mjs", options: { url: app.url, renamed } },
      ...(checkFocus ? { observers: [{ use: join(packages, "focus/src/observer.ts") }] } : {}),
      options: {
        assertionTimeoutMs: 1_000, entryBindingAttribute: "data-entry",
        // Only the policy says that a user is meant to take a movement by the shortcut that an object exposes.
        ...(shortcuts ? { materialisation: { options: { shortcuts: [{ role: "button", name: "Cancel" }] } } } : {}),
        ...(process.env.JOURNEY_MESH_CHROMIUM ? { launchOptions: { executablePath: process.env.JOURNEY_MESH_CHROMIUM } } : {})
      }
    } },
    tests: { rename: {
      // Every file is a journey item of the same Graph: the same model document, selected for another member of the files.
      journeys: files.map((file) => ({
        id: file, source: "./files-menu.yamlld", select: `urn:scenario:${scenario}`, executor: "web",
        resolver: { use: "scenario", options: {
          members: { "urn:collection:files": `urn:locator:${file}-file` },
          select: scenario === "save"
            ? [...renameSelect.slice(0, 3), { command: "urn:c:enter-name" }, { command: "urn:c:submit" }]
            : [...renameSelect.slice(0, 3), { command: "urn:c:cancel" }]
        } },
        ...(checkFocus ? { checks: ["focus/restore"] } : {})
      })),
      inputModes: [{ id: mode, journeys: Object.fromEntries(files.map((file) => [file, mode])) }],
      environment: { use: "./environment.mjs", options: { url: app.url, renamed, identities: ["notes", "report"], effects: ["urn:effect:rename"] } },
      materialisation: "./generated/rename.ujg.yamlld"
    } }
  }));
  const generated = join(directory, "generated");
  return {
    config,
    async materialise() {
      app.reset();
      const { tests: [outcome], errors } = await materialiseSuite(config);
      assert.deepEqual(errors, []);
      app.reset();
      return outcome!;
    },
    /** What each movement of the run did, and every message that its record holds. */
    async run() {
      app.reset();
      const { ok, errors, tests: [tested] } = await runSuite(config);
      assert.deepEqual(errors, []);
      const operations = tested!.result.evidence.executions.flatMap((execution) => execution.operations).filter(({ operationKind }) => operationKind === "transition");
      return { ok, movements: operations.map(({ outcome, continuedWith }) => [outcome.kind, ...(continuedWith ? ["continued"] : [])]), failures: messages(tested), record: JSON.stringify(tested) };
    },
    async record(): Promise<MaterialisationRecord> {
      const [name, ...others] = (await readdir(generated)).filter((file) => file.endsWith(".json"));
      assert.deepEqual(others, []);
      return JSON.parse(await readFile(join(generated, name!), "utf8"));
    },
    bytes: () => readFile(join(generated, "rename.ujg.yamlld"), "utf8"),
    document: async () => (parse(await readFile(join(generated, "rename.ujg.yamlld"), "utf8")) as { nodes: Record<string, unknown>[] }).nodes
  };
}

/** Every failure message that a record holds. */
const messages = (value: unknown): string[] => value && typeof value === "object"
  ? Object.entries(value).flatMap(([key, item]) => key === "message" && typeof item === "string" ? [item] : messages(item)) : [];

const ofType = (nodes: Record<string, unknown>[], type: string) => nodes.filter((node) => node.type === type);
const isScoped = (iri: unknown) => String(iri).startsWith("urn:journey-mesh:scope:");

for (const layout of ["table", "cards"] as const satisfies readonly Layout[]) {
  test(`${layout}: a rename is saved and verified in the store, and the dialog is left by cancelling with the pointer and by Escape, each returning to the file that opened it`, async (t) => {
    const app = await serveFiles(t, { layout });
    for (const [label, variant] of [
      ["save", { scenario: "save" }],
      ["cancel by pointer", { scenario: "cancel", mode: "pointer" }],
      ["cancel by Escape", { scenario: "cancel", shortcuts: true }]
    ] as const) {
      const { materialise, run, document } = await suite(t, app, { ...variant, checkFocus: true });
      const prepared = await materialise();
      assert.ok(prepared.kind === "materialised", `${label}: ${JSON.stringify(prepared)}`);
      assert.deepEqual(prepared.failures, [], label);
      const nodes = await document();
      assert.equal(ofType(nodes, "ShortcutStep").length, label === "cancel by Escape" ? 1 : 0, `${label}: only a shortcut that the configuration names is taken`);

      const performed = await run();
      assert.equal(performed.ok, true, `${label}: ${performed.failures.join("; ")}`);
      assert.match(performed.record, /Focus returns after /, `${label}: the return to the file was checked`);
      assert.deepEqual(app.files().map(({ id, name }) => [id, name]), [["report", "report.txt"], ["notes", label === "save" ? renamed : "notes.txt"]], `${label}: the store holds what the rename did, and only that, under the identities it was seeded with`);
      app.reset();
    }
  });
}

test("the files are laid out in two ways, whose ways of being reached are their own, and one Graph is performed in both", async (t) => {
  const waysIn = async (layout: Layout) => {
    const app = await serveFiles(t, { layout });
    const { materialise, document, run } = await suite(t, app, { scenario: "save" });
    assert.ok((await materialise()).kind === "materialised");
    const nodes = await document();
    assert.equal((await run()).ok, true);
    return ofType(nodes, "MoveStep").filter((node) => String(node.stepMoveKind).endsWith("nextStop")).length;
  };
  assert.notEqual(await waysIn("table"), await waysIn("cards"), "the controls come in another order, so the stops to reach them are other ones");
});

test("two files are two journey items of one Graph, and renaming each in turn does not mistake the one for the other", async (t) => {
  const app = await serveFiles(t);
  const { materialise, run, document, record } = await suite(t, app, { files: ["notes", "report"], checkFocus: true });
  const prepared = await materialise();
  assert.ok(prepared.kind === "materialised", JSON.stringify(prepared));
  assert.deepEqual(prepared.failures, []);

  const nodes = await document();
  const ways = ofType(nodes, "TransitionMaterialization");
  const endsOf = (transition: string) => new Set(ways.filter((node) => node.materializationTransition === transition).map((node) => JSON.stringify([node.materializationSourceLocator, node.materializationDestinationLocator])));
  assert.equal(endsOf("urn:t:rename").size, 2, "the same Rename of the same menu is one end in the file notes, and another in the file report");
  assert.equal(endsOf("urn:t:option-border").size, 4, "and so is each movement between the options of the two");
  assert.ok([...ways, ...ofType(nodes, "FallbackTransitionMaterialization")].every((node) => ["materializationSourceLocator", "materializationDestinationLocator"].every((key) => node[key] === undefined || !isScoped(node[key]) || String(node[key]).includes("-file"))));
  assert.deepEqual((await record()).path.map(({ journey }) => journey), ["notes", "report"]);

  const performed = await run();
  assert.equal(performed.ok, true, performed.failures.join("; "));
  assert.deepEqual(app.files().map(({ id, name }) => [id, name]), [["report", renamed], ["notes", renamed]], "each file of the store was renamed once, and each by its own item");
});

test("the controls a pointer acts on are the ones inside their own file, though the menu of another file is open and offers the same ones", async (t) => {
  const app = await serveFiles(t, { open: ["report"] });
  const { materialise, run, document } = await suite(t, app, { scenario: "cancel", mode: "pointer", checkFocus: true });
  const prepared = await materialise();
  assert.ok(prepared.kind === "materialised", JSON.stringify(prepared));
  assert.deepEqual(prepared.failures, []);
  const nodes = await document();
  const pointed = ofType(nodes, "MoveStep").filter((node) => String(node.stepMoveKind).endsWith("pointAt"));
  assert.ok(pointed.length >= 3 && pointed.filter((node) => isScoped(node.stepLocator)).length >= 2, "pointing at an option and at the control that opens the menu is inside the file");
  const performed = await run();
  assert.equal(performed.ok, true, performed.failures.join("; "));
  assert.match(performed.record, /Focus returns after /);
});

/** What each variant of the application does to a document that was prepared against another one. */
async function prepared(t: TestContext, prepare: Behaviour, variant: Variant = {}) {
  const app = await serveFiles(t, prepare);
  const files = await suite(t, app, variant);
  const outcome = await files.materialise();
  assert.ok(outcome.kind === "materialised", JSON.stringify(outcome));
  return { app, outcome, ...files };
}

test("a document prepared against a menu that ignores the arrow keys fails on it, continues by the pointer, and passes unchanged once the menu works", async (t) => {
  const { app, outcome, run, bytes, record } = await prepared(t, { arrows: "ignored" }, { scenario: "cancel" });
  assert.ok(outcome.failures.length > 0, "the canonical way to the next item failed, and each failure stays recorded");
  assert.ok(outcome.failures.every(({ message }) => /menuitem|ArrowDown|focus|start/i.test(message)), JSON.stringify(outcome.failures));
  const before = await bytes();
  const failed = (await record()).inputModes[0]!.operations.filter(({ result }) => result.kind === "failed");
  assert.ok(failed.length > 0);

  const broken = await run();
  assert.equal(broken.ok, false);
  assert.ok(broken.movements.some((movement) => movement.join() === "failed,continued"), `the pointer way was taken after the keyboard way failed: ${JSON.stringify(broken.movements)}`);
  app.behave({});
  const fixed = await run();
  assert.deepEqual(fixed.failures, []);
  assert.equal(fixed.ok, true);
  assert.ok(fixed.movements.every((movement) => movement.join() === "passed"), JSON.stringify(fixed.movements));
  assert.equal(await bytes(), before, "the same bytes were performed");
});

test("a document prepared against a healthy application fails where a member is missing or ambiguous, and nothing is looked for again", async (t) => {
  const { app, run, bytes, record } = await prepared(t, {}, { scenario: "cancel", checkFocus: true });
  const document = await bytes(), generated = await record();
  assert.equal((await run()).ok, true);
  const scoped = "urn%3Alocator%3Anotes-file";
  for (const [label, behaviour, failure] of [
    ["the option that opens the dialog is gone", { rename: "missing" }, new RegExp(`focus is at menuitem "Delete", expected urn:journey-mesh:scope:${scoped}`)],
    ["there are two of the option", { rename: "twice" }, new RegExp(`destination endpoint menuitem "Rename" \\(urn:journey-mesh:scope:${scoped}:urn%3Alocator%3Arename\\) failed verification: Expected locator count 1; last value: count:2`)],
    ["the file is not listed", { listing: "without-notes" }, /Expected locator count 1; last value: count:0/],
    ["the file is listed twice", { listing: "notes-twice" }, /Expected locator count 1; last value: count:2/]
  ] as const satisfies readonly (readonly [string, Behaviour, RegExp])[]) {
    app.behave(behaviour);
    const performed = await run();
    assert.equal(performed.ok, false, label);
    assert.match(performed.failures.join("\n"), failure, label);
  }
  app.behave({});
  assert.equal((await run()).ok, true, "and the application once corrected passes the same bytes");
  assert.equal(await bytes(), document, "nothing was written by any of the runs");
  assert.deepEqual(await record(), generated);
});

test("a rename that the application does not keep fails the identical document at its Effect, though the page says that it was saved", async (t) => {
  const { app, run } = await prepared(t, {}, { scenario: "save" });
  assert.equal((await run()).ok, true);
  app.reset();
  app.behave({ store: "forgets" });
  const performed = await run();
  assert.equal(performed.ok, false);
  assert.match(performed.failures.join("\n"), /Effect urn:effect:rename: 0 files are named renamed\.txt, and 1 were to be/);
});

test("a dialog that returns to the Rename of another file fails the identical document, though a Rename is visible and focused", async (t) => {
  const { app, run } = await prepared(t, {}, { checkFocus: true });
  assert.equal((await run()).ok, true);
  for (const [returnsTo, message] of [
    // The Rename that is visible is the other file's: what is expected at the notes file's is not there, though a locator without the file would find one.
    ["other", /Expected locator count 1; last value: count:0/],
    ["focus-elsewhere", /Focus did not return to the control that performed Rename/]
  ] as const) {
    app.behave({ returnsTo });
    const performed = await run();
    assert.equal(performed.ok, false, returnsTo);
    assert.match(performed.failures.join("\n"), message, returnsTo);
  }
  app.behave({});
  assert.equal((await run()).ok, true, "and the application once corrected passes the same bytes, without preparing again");
});

test("a shortcut that the configuration names is a canonical way like any other: an object that exposes none is unknown, and one that is ignored is no ground to continue by pointer", async (t) => {
  const unadvertised = await suite(t, await serveFiles(t, { escape: "unadvertised" }), { scenario: "cancel", shortcuts: true });
  const unknown = await unadvertised.materialise();
  assert.ok(unknown.kind === "failed", JSON.stringify(unknown));
  assert.match(unknown.error.message, /Cancel \(urn:t:cancel\): the intended way is not known: button "Cancel" is configured to be taken by its shortcut, and it exposes none/);
  assert.equal(existsSync(unknown.path), false);

  // Input was sent, and nothing says that the dialog is still there to continue from, so the pointer that the selector permits is not taken.
  const app = await serveFiles(t, { escape: "ignored" });
  const { materialise, run, document } = await suite(t, app, { scenario: "cancel", shortcuts: true });
  const stopped = await materialise();
  assert.ok(stopped.kind === "failed", JSON.stringify(stopped));
  assert.match(stopped.error.message, /Cancel \(urn:t:cancel\): it was performed, but what follows was not observed/);
  assert.equal(existsSync(stopped.path), false);

  app.behave({});
  const generated = await materialise();
  assert.ok(generated.kind === "materialised", JSON.stringify(generated));
  assert.deepEqual(generated.failures, []);
  const shortcuts = ofType(await document(), "ShortcutStep");
  assert.equal(shortcuts.length, 1, "the shortcut that the page exposes is the step");
  assert.deepEqual(shortcuts[0]!.extensions, { "urn:openuji:playwright:shortcut": { keys: "Escape" } }, "and it names the keys, so that another listing of shortcuts does not change which are performed");
  assert.equal((await run()).ok, true);
});
