// A path is generated once from a page that does not work as intended, and the same document then fails on that page
// and passes on the repaired one. Set JOURNEY_MESH_CHROMIUM to use an installed Chromium executable.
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

const actions = { role: "button", name: "Actions" }, rename = { role: "menuitem", name: "Rename" }, save = { role: "button", name: "Save" };
const source = linearJourney(
  [{ role: "region", name: "Files" }, { role: "menu", name: "File actions" }, { role: "dialog", name: "Rename file" }, { role: "region", name: "Renamed files" }],
  [actions, rename, save]
);

/** What the page does where it can go wrong. */
type Behavior = Readonly<{ onArrow: string; onEnter: string; byPointer: string; modal: boolean; /** Whether Tab stops at every item. */ stops: boolean }>;
const intended: Behavior = { onArrow: "next.focus()", onEnter: "openDialog(field)", byPointer: "openDialog()", modal: true, stops: false };
const ignoresArrows: Behavior = { ...intended, onArrow: "" };

const page = ({ onArrow, onEnter, byPointer, modal, stops }: Behavior) => `<title>Files</title>
<section role="region" aria-label="Files" id="files"><button id="actions" aria-haspopup="menu">Actions</button>
  <div role="menu" aria-label="File actions" id="menu" hidden>${["open", "share", "rename"].map((id) => `<div role="menuitem" tabindex="${stops ? 0 : -1}" id="${id}">${id[0]!.toUpperCase()}${id.slice(1)}</div>`).join("")}</div>
  <input aria-label="Zoom" id="zoom" value="1">
</section>
<div role="dialog" ${modal ? 'aria-modal="true"' : ""} aria-label="Rename file" id="dialog" hidden><label>Name <input id="field"></label><button id="save">Save</button><button id="cancel">Cancel</button></div>
<section role="region" aria-label="Renamed files" id="renamed" hidden>Done</section>
<script>
const items = [...menu.children];
const openDialog = (focused) => { menu.hidden = true; files.hidden = ${!modal}; dialog.hidden = false; focused ? focused.focus() : document.activeElement.blur(); };
actions.addEventListener("click", () => { menu.hidden = false; items[0].focus(); });
menu.addEventListener("keydown", (event) => {
  const next = items[items.indexOf(document.activeElement) + 1];
  if (event.key === "ArrowDown" && next) { ${onArrow} }
  if (event.key === "Home") items[0].focus();
  if (event.key === "End") items.at(-1).focus();
  if (event.key === "Enter" && document.activeElement === rename) { ${onEnter} }
});
rename.addEventListener("click", () => { ${byPointer} });
save.addEventListener("click", () => { dialog.hidden = true; files.hidden = true; renamed.hidden = false; });
</script>`;

const client = `
import { webClientContract } from ${JSON.stringify(import.meta.resolve("@journey-mesh/platform-web"))};
export const journeyMeshPlugin = {
  kind: "client", clientContract: webClientContract, parse: (options) => options, structureInputs: () => ({}),
  create: ({ url }) => ({ name: "local-file", resolveEntry: () => ({ kind: "url", url }), resolveTransitionValue: () => undefined })
};`;

type Choices = Readonly<{ use?: string; executor?: Record<string, unknown>; fallbackModalities?: readonly string[]; files?: Readonly<Record<string, string>> }>;

async function suite(t: TestContext, { use = join(packages, "executor-playwright/src/plugin.ts"), executor = {}, fallbackModalities = ["observability:pointer"], files = {} }: Choices = {}) {
  const directory = await mkdtemp(join(tmpdir(), "materialise-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const html = join(directory, "files.html"), config = join(directory, "suite.yaml"), document = join(directory, "generated/rename.ujg.yamlld");
  await writeFile(join(directory, "source.ujg.jsonld"), JSON.stringify(source));
  for (const [name, content] of Object.entries({ "client.mjs": client, ...files })) await writeFile(join(directory, name), content);
  await writeFile(config, stringify({
    kind: "suite", model: { use: join(packages, "model-ujg/src/plugin.ts") },
    modalitySelectors: { keyboard: { use: join(packages, "modality-selectors/src/plugin.ts"), options: { preset: "keyboard-only", fallbackModalities } } },
    executors: { web: {
      use, client: { use: "./client.mjs", options: { url: pathToFileURL(html).href } },
      options: { assertionTimeoutMs: 1_000, ...(process.env.JOURNEY_MESH_CHROMIUM ? { launchOptions: { executablePath: process.env.JOURNEY_MESH_CHROMIUM } } : {}), ...executor }
    } },
    tests: { rename: {
      journeys: [{ id: "files", source: "./source.ujg.jsonld", select: "urn:scenario:linear", executor: "web" }], inputModes: [{ id: "keyboard", journeys: { files: "keyboard" } }],
      materialisation: "./generated/rename.ujg.yamlld"
    } }
  }));
  const show = (behavior: Behavior) => writeFile(html, page(behavior));
  return {
    config,
    document: () => readFile(document, "utf8"),
    async materialise(behavior: Behavior) {
      await show(behavior);
      const { tests: [outcome], errors } = await materialiseSuite(config);
      assert.deepEqual(errors, []);
      return outcome!;
    },
    /** What each movement did, and the message of the first failure. */
    async run(behavior: Behavior) {
      await show(behavior);
      const { ok, errors, tests: [tested] } = await runSuite(config);
      assert.deepEqual(errors, []);
      const [execution] = tested!.result.evidence.executions;
      return {
        ok, movements: execution!.operations.filter(({ operationKind }) => operationKind === "transition").map(({ outcome, continuedWith }) => [outcome.kind, ...(continuedWith ? ["continued"] : [])]),
        failures: execution!.operations.flatMap(({ outcome }) => outcome.kind === "failed" ? [outcome.error.message] : [])
      };
    },
    async record(): Promise<MaterialisationRecord> {
      const [name, ...others] = (await readdir(join(directory, "generated"))).filter((file) => file.endsWith(".json"));
      assert.deepEqual(others, []);
      return JSON.parse(await readFile(join(directory, "generated", name!), "utf8"));
    }
  };
}

test("a path generated from a broken menu fails on it, and passes unchanged once the menu works", async (t) => {
  const { materialise, run, record, document } = await suite(t);
  const generated = await materialise(ignoresArrows);
  assert.ok(generated.kind === "materialised", JSON.stringify(generated));
  assert.deepEqual(generated.failures.map(({ transition }) => transition), ["Rename", "Save"]);
  const [renamed, saved] = generated.failures;
  assert.match(renamed!.message, /menuitem|ArrowDown|focus/i);
  assert.match(saved!.message, /start/i);

  const bytes = await document();
  const { inputModes: [mode], policies } = await record();
  assert.deepEqual(policies, [{ executor: "web", name: "accessible-navigation", version: "2", options: { overrides: [], shortcuts: [] } }]);
  assert.deepEqual(mode!.operations.map(({ expectedStart, actualPosition, result }) => [expectedStart, actualPosition, result.kind]), [
    ["the start of the document", "the document, where no object has focus", "performed"],
    ['menuitem "Open"', 'menuitem "Open"', "failed"],
    ['textbox "Name"', "the document, where no object has focus", "failed"]
  ]);

  const broken = await run(ignoresArrows);
  assert.equal(broken.ok, false);
  assert.deepEqual(broken.movements, [["passed"], ["failed", "continued"], ["failed", "continued"]]);
  assert.deepEqual(await run(intended), { ok: true, movements: [["passed"], ["passed"], ["passed"]], failures: [] });
  assert.equal(await document(), bytes);
});

const ofMovement = async ({ record }: Awaited<ReturnType<typeof suite>>, { name }: { name: string }) => {
  const { operations } = (await record()).inputModes[0]!;
  const { expectedStart, actualPosition, result } = operations.find(({ operation }) => operation.endsWith(name.toLowerCase()))!;
  return { expectedStart, actualPosition, result: result.kind };
};
const cancel = "document.getElementById('cancel')";

test("a fallback that leaves the user somewhere else does not change where the next way is meant to start", async (t) => {
  const menu = await suite(t);
  assert.equal((await menu.materialise({ ...ignoresArrows, byPointer: `openDialog(${cancel})` })).kind, "materialised");
  assert.deepEqual(await ofMovement(menu, save), { expectedStart: 'textbox "Name"', actualPosition: 'button "Cancel"', result: "failed" });
  assert.equal((await menu.run(intended)).ok, true);
});

test("neither does the intended way, when the product puts the user somewhere else", async (t) => {
  const menu = await suite(t);
  const misplaced = { ...intended, onEnter: `openDialog(${cancel})` };
  assert.equal((await menu.materialise(misplaced)).kind, "materialised");
  assert.deepEqual(await ofMovement(menu, rename), { expectedStart: 'menuitem "Open"', actualPosition: 'menuitem "Open"', result: "performed" });
  assert.deepEqual(await ofMovement(menu, save), { expectedStart: 'textbox "Name"', actualPosition: 'button "Cancel"', result: "failed" });
  const { ok, movements, failures } = await menu.run(misplaced);
  assert.deepEqual([ok, movements], [false, [["passed"], ["passed"], ["failed", "continued"]]]);
  assert.match(failures[0]!, /start not reached, the user must start at textbox "Name".*focus is at button "Cancel"/s);
});

/** The error of a path that was not generated. The document and record of `existing` behavior must survive it. */
async function notMaterialised(menu: Awaited<ReturnType<typeof suite>>, behavior: Behavior): Promise<string> {
  const before = [await menu.document(), await menu.record()];
  const outcome = await menu.materialise(behavior);
  assert.ok(outcome.kind === "failed", JSON.stringify(outcome));
  assert.deepEqual([await menu.document(), await menu.record()], before);
  return outcome.error.message;
}

test("nothing is published when the policy cannot say where the user is, and the movement before it is named", async (t) => {
  const menu = await suite(t);
  await menu.materialise(intended);
  assert.match(await notMaterialised(menu, { ...intended, modal: false }), /^Save \(urn:transition:save\): .*after Rename \(urn:transition:rename\) is not known/);
});

test("an activation that does nothing stops both commands, because it was sent", async (t) => {
  const menu = await suite(t);
  await menu.materialise(intended);
  const ignoresEnter = { ...intended, onEnter: "" };
  assert.match(await notMaterialised(menu, ignoresEnter), /^Rename \(urn:transition:rename\): it was performed, but what follows was not observed/);
  const { ok, movements } = await menu.run(ignoresEnter);
  assert.deepEqual([ok, movements], [false, [["passed"], ["passed"]]], "Save is never reached, and no fallback ran");
});

test("a move that changes something before it fails stops both commands", async (t) => {
  const menu = await suite(t);
  await menu.materialise(intended);
  const zooms = { ...intended, onArrow: "zoom.value = Number(zoom.value) + 1" };
  assert.match(await notMaterialised(menu, zooms), /^Rename \(urn:transition:rename\): the intended way failed .* the application may have changed/s);
  const { ok, movements } = await menu.run(zooms);
  assert.deepEqual([ok, movements], [false, [["passed"], ["failed"]]]);
});

test("without another permitted modality, the same one is searched from where the user is", async (t) => {
  const menu = await suite(t, { fallbackModalities: [] });
  const generated = await menu.materialise({ ...ignoresArrows, stops: true });
  assert.ok(generated.kind === "materialised", JSON.stringify(generated));
  assert.deepEqual(generated.failures.map(({ transition }) => transition), ["Rename"]);
  assert.deepEqual((await menu.run({ ...ignoresArrows, stops: true })).movements, [["passed"], ["failed", "continued"], ["passed"]]);
  assert.equal((await menu.run(intended)).ok, true);
  const looped = await notMaterialised(menu, ignoresArrows);
  assert.match(looped, /no other fallback is prepared; focus did not come back to menuitem "Open"/);
});

const jumps = `
import { playwrightExecutorPlugin } from ${JSON.stringify(join(packages, "executor-playwright/src/plugin.ts"))};
const firstStop = ({ surfaces }) => surfaces.at(-1).stops.map((stop) => stop.kind === "widget" ? stop.items[0] : stop.object);
export const journeyMeshPlugin = playwrightExecutorPlugin({ policies: [{
  name: "jumps", version: "3",
  parse({ item = "operability:lastItem", ...others }) { if (Object.keys(others).length) throw new Error("only item is an option"); return { item }; },
  canonical: ({ target, modality }, { item }) => ({ steps: [
    { kind: "move", moveKindId: modality === "observability:pointer" ? "operability:pointAt" : target.role === "menuitem" ? item : "operability:nextStop", to: target }, { kind: "activation" }
  ] }),
  startAfter: (end, structure) => {
    const object = end.kind === "entry" ? undefined : firstStop(structure).find(({ role }) => role === "menuitem" || role === "textbox");
    return object ? { at: "object", object } : { at: "document" };
  }
}] });`;

test("a project brings its own policy, and only the executor's options name it", async (t) => {
  const choose = (policy: string, options = {}) => suite(t, { use: "./executor.mjs", files: { "executor.mjs": jumps }, executor: { materialisation: { policy, options } } });
  const menu = await choose("jumps");
  const generated = await menu.materialise(ignoresArrows);
  assert.ok(generated.kind === "materialised", JSON.stringify(generated));
  assert.deepEqual(generated.failures, []);
  assert.deepEqual((await menu.record()).policies, [{ executor: "web", name: "jumps", version: "3", options: { item: "operability:lastItem" } }]);
  assert.equal((await menu.run(ignoresArrows)).ok, true);

  await assert.rejects(validateSuite((await choose("hops")).config), /Unknown interaction policy hops; available: accessible-navigation, jumps/);
  await assert.rejects(validateSuite((await choose("jumps", { speed: 2 })).config), /Interaction policy jumps: only item is an option/);
});

const unconfirmingExecutor = `
import { writeFileSync } from "node:fs";
import { playwrightExecutorPlugin } from ${JSON.stringify(join(packages, "executor-playwright/src/plugin.ts"))};
const base = playwrightExecutorPlugin();
export const journeyMeshPlugin = {
  ...base,
  parse: ({ logFile, ...rest }, context, meta) => ({ ...base.parse(rest, context, meta), logFile }),
  materialisation: {
    inputs: ({ logFile: _logFile, ...settings }) => base.materialisation.inputs(settings),
    create({ logFile, ...settings }, context, dependencies) {
      const built = base.materialisation.create(settings, context, dependencies);
      const trace = { confirmedCalls: 0, searchCalls: 0, keysDuringConfirmOrAfter: 0 };
      const record = () => writeFileSync(logFile, JSON.stringify(trace));
      record();
      let livePage;
      const executor = {
        name: built.executor.name,
        version: built.executor.version,
        describeOperation: (op) => built.executor.describeOperation?.(op),
        validateTransitionDecision: (op, decision) => built.executor.validateTransitionDecision?.(op, decision),
        createSession(input) {
          const inner = built.executor.createSession(input);
          return {
            start: () => inner.start(),
            openEntry: (op) => inner.openEntry(op),
            assertState: (op) => inner.assertState(op),
            performTransition: (op, decision) => inner.performTransition(op, decision),
            recordControlFlow: (op) => inner.recordControlFlow(op),
            close: () => inner.close?.(),
            async confirmState(operation) {
              trace.confirmedCalls++;
              // Mutate the real page so the source menu State no longer holds, then run the real confirmState check.
              const { page } = await inner.pageFor(operation);
              livePage = page;
              await page.evaluate(() => {
                window.__keysAfterConfirm = 0;
                window.addEventListener("keydown", () => { window.__keysAfterConfirm++; }, true);
                document.getElementById("menu")?.removeAttribute("aria-label");
              });
              try { return await inner.confirmState(operation); }
              finally { trace.keysDuringConfirmOrAfter = await page.evaluate(() => window.__keysAfterConfirm); record(); }
            }
          };
        }
      };
      const provider = {
        modalitiesFor: (movement) => built.provider.modalitiesFor(movement),
        derive: (movement, modalities) => built.provider.derive(movement, modalities),
        unusedOptions: () => built.provider.unusedOptions(),
        async search(movement, modalityId) {
          trace.searchCalls++;
          record();
          try { return await built.provider.search(movement, modalityId); }
          finally { if (livePage) trace.keysDuringConfirmOrAfter = await livePage.evaluate(() => window.__keysAfterConfirm); record(); }
        }
      };
      return { executor, provider };
    }
  }
};`;

test("in a real browser, failed source confirmation prevents fallback discovery and sends no further keyboard input", async (t) => {
  for (const fallbackModalities of [[], ["observability:pointer"]] as const) {
    const directory = await mkdtemp(join(tmpdir(), "materialise-trace-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const logFile = join(directory, "trace.json");
    const menu = await suite(t, {
      use: "./executor.mjs",
      files: { "executor.mjs": unconfirmingExecutor },
      fallbackModalities,
      executor: { assertionTimeoutMs: 250, logFile }
    });
    // Same-modality Tab discovery IS permitted (stops: true) and would succeed if confirmState did not refuse.
    const outcome = await menu.materialise({ ...ignoresArrows, stops: true });
    assert.ok(outcome.kind === "failed", JSON.stringify(outcome));
    assert.match(outcome.error.message, /the source State was not confirmed again/);
    const trace = JSON.parse(await readFile(logFile, "utf8")) as { confirmedCalls: number; searchCalls: number; keysDuringConfirmOrAfter: number };
    assert.equal(trace.confirmedCalls, 1, `fallbackModalities=${JSON.stringify(fallbackModalities)}`);
    assert.equal(trace.searchCalls, 0, "provider.search must never be invoked after refused source confirmation");
    assert.equal(trace.keysDuringConfirmOrAfter, 0, "zero physical keys may be sent after source confirmation fails");
  }
});
