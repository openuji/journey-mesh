import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { pathToFileURL } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import type { JourneyInputAction } from "@journey-mesh/core";
import type {
  ResolvedAccessibleLocator,
  ResolvedMaterializationStep,
  ResolvedTransitionMaterialization,
  TransitionPlanOperation
} from "@journey-mesh/execution-model";
import { runJourney, type JourneyPlan } from "@journey-mesh/runner";
import {
  PlaywrightStepPerformer,
  defaultPlaywrightKeyboard,
  parsePlaywrightKeyboard,
  parsePlaywrightTransientUi,
  playwrightExecutor,
  toPlaywrightLocator,
  type PlaywrightKeyboard,
  type PlaywrightRecordedCommand,
  type PlaywrightTransientUi
} from "../src/index.js";

let browser: Browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

const keyboard = "observability:keyboard";
const pointer = "observability:pointer";
const textEntry = "urn:openuji:input-modality:keyboard-text-entry";

const locator = (id: string, role: string, accessibleName?: string): ResolvedAccessibleLocator =>
  ({ id, role, ...(accessibleName ? { accessibleName } : {}), features: [{ id: `${id}:exact`, name: "accessible-name-exact", value: "true" }], contexts: [] });
const tab = (name: string) => locator(`urn:locator:${name.toLowerCase()}-tab`, "tab", name);

let stepSequence = 0;
const move = (kind: string, target?: ResolvedAccessibleLocator): ResolvedMaterializationStep =>
  ({ id: `urn:step:${stepSequence++}`, kind: "move", moveKind: { id: kind, type: kind === "operability:pointAt" ? "move" : "focus" }, ...(target ? { locator: target } : {}) });
const activate = (target?: ResolvedAccessibleLocator): ResolvedMaterializationStep =>
  ({ id: `urn:step:${stepSequence++}`, kind: "activation", ...(target ? { locator: target } : {}) });
const materialization = (modality: string, steps: ResolvedMaterializationStep[], startLocator?: ResolvedAccessibleLocator): ResolvedTransitionMaterialization =>
  ({ id: `urn:material:${stepSequence++}`, transitionId: "urn:transition", modality: { id: modality }, steps, ...(startLocator ? { startLocator } : {}) });

type Logged = PlaywrightRecordedCommand & { gesture?: string };

async function fixture(html: string, run: (page: Page, perform: (m: ResolvedTransitionMaterialization, keys?: PlaywrightKeyboard, transientUi?: PlaywrightTransientUi) => Promise<Logged[]>) => Promise<void>): Promise<void> {
  const page = await browser.newPage();
  try {
    await page.setContent(html);
    const pointerState = {};
    await run(page, async (m, keys = defaultPlaywrightKeyboard, transientUi) => {
      const log: Logged[] = [];
      await new PlaywrightStepPerformer({
        page, keyboard: keys, transientUi, pointer: pointerState, timeoutMs: 500,
        record: async (command, work) => { let gesture: string | undefined; await work((value) => { gesture = value; }); log.push({ ...command, ...(gesture ? { gesture } : {}) }); }
      }).perform(m);
      return log;
    });
  } finally { await page.close(); }
}

/** A WAI-ARIA tab list with manual activation; `roving: false` puts every tab in the tab sequence. */
function tabsPage({ roving = true, arrows = true, vertical = false } = {}): string {
  return `<button>Before</button>
  <div role="tablist" aria-label="Pages"${vertical ? ' aria-orientation="vertical"' : ""}>
    <button role="tab" aria-selected="true" tabindex="0">Home</button>
    <button role="tab" aria-selected="false" tabindex="${roving ? -1 : 0}">Drafts</button>
    <button role="tab" aria-selected="false" tabindex="${roving ? -1 : 0}">Backlog</button>
  </div>
  <button>After</button>
  <h2 id="shown">Home</h2>
  <script>
    const tabs = [...document.querySelectorAll('[role=tab]')];
    for (const tab of tabs) tab.addEventListener('click', () => {
      for (const other of tabs) { other.setAttribute('aria-selected', String(other === tab)); if (${roving}) other.tabIndex = other === tab ? 0 : -1; }
      document.getElementById('shown').textContent = tab.textContent;
    });
    if (${arrows}) document.querySelector('[role=tablist]').addEventListener('keydown', (event) => {
      const index = tabs.indexOf(document.activeElement);
      const next = { ${vertical ? "ArrowDown" : "ArrowRight"}: tabs[(index + 1) % tabs.length], ${vertical ? "ArrowUp" : "ArrowLeft"}: tabs[(index + tabs.length - 1) % tabs.length], Home: tabs[0], End: tabs[tabs.length - 1] }[event.key];
      if (!next) return;
      event.preventDefault();
      if (${roving}) for (const other of tabs) other.tabIndex = other === next ? 0 : -1;
      next.focus();
    });
  </script>`;
}

const shown = (page: Page) => page.locator("#shown").textContent();

test("a declared keyboard path reaches the middle tab with focus moves and activates it", async () => {
  await fixture(tabsPage(), async (page, perform) => {
    const log = await perform(materialization(keyboard, [move("operability:nextStop"), move("operability:nextStop", tab("Home")), move("operability:nextItem", tab("Drafts")), activate(tab("Drafts"))]));
    assert.equal(await shown(page), "Drafts");
    assert.deepEqual(log.map((entry) => [entry.command, entry.gesture]), [["move", "Tab"], ["move", "Tab"], ["move", "ArrowRight"], ["activate", "Enter"]]);
    assert.ok(log.every((entry) => entry.stepId && entry.materializationId));
    const last = await perform(materialization(keyboard, [move("operability:lastItem", tab("Backlog")), move("operability:firstItem", tab("Home")), activate()], tab("Drafts")));
    assert.deepEqual(last.map((entry) => entry.gesture), ["End", "Home", "Enter"]);
    assert.equal(await shown(page), "Home");
  });
});

test("a tab list that is several tab stops fails where the declared next stop is expected", async () => {
  await fixture(tabsPage({ roving: false }), async (page, perform) => {
    await assert.rejects(
      perform(materialization(keyboard, [move("operability:nextStop"), move("operability:nextStop", tab("Home")), move("operability:nextStop", locator("urn:locator:after", "button", "After"))])),
      /MoveStep operability:nextStop via Tab from tab "Home"\); last value: focus is at tab "Drafts", expected urn:locator:after/
    );
    assert.equal(await shown(page), "Home");
  });
});

test("a tab list without arrow-key handling fails because focus does not move", async () => {
  await fixture(tabsPage({ arrows: false }), async (_page, perform) => {
    await assert.rejects(
      perform(materialization(keyboard, [move("operability:nextStop"), move("operability:nextStop", tab("Home")), move("operability:nextItem", tab("Drafts")), activate()])),
      /MoveStep operability:nextItem via ArrowRight from tab "Home"\); last value: focus did not move/
    );
  });
});

test("orientation comes from mesh configuration, never from the page", async () => {
  const path = () => materialization(keyboard, [move("operability:nextStop"), move("operability:nextStop", tab("Home")), move("operability:nextItem", tab("Drafts")), activate()]);
  await fixture(tabsPage({ vertical: true }), async (page, perform) => {
    await assert.rejects(perform(path()), /via ArrowRight .*focus did not move/);
  });
  await fixture(tabsPage({ vertical: true }), async (page, perform) => {
    await perform(path(), parsePlaywrightKeyboard({ moves: { "operability:nextItem": { tab: "ArrowDown" } } }));
    assert.equal(await shown(page), "Drafts");
  });
});

test("a role the key table does not list fails instead of guessing a key", async () => {
  const page = `<div role="menu" aria-label="Sort"><div role="menuitemradio" aria-checked="true" tabindex="0">Name</div><div role="menuitemradio" aria-checked="false" tabindex="-1">Date</div></div>`;
  await fixture(page, async (_page, perform) => {
    await assert.rejects(
      perform(materialization(keyboard, [move("operability:nextStop"), move("operability:nextItem")])),
      /no key for moves\["operability:nextItem"\] at menuitemradio "Name"; name its role or "\*" in executors.<name>.options.keyboard.moves\["operability:nextItem"\]/
    );
  });
});

test("an active descendant is where the user is, while typed keys stay in the combobox", async () => {
  const page = `<label for="who">Recipient</label>
    <input id="who" role="combobox" aria-expanded="true" aria-controls="list" aria-autocomplete="list">
    <ul id="list" role="listbox" aria-label="Suggestions"><li id="o1" role="option">One</li><li id="o2" role="option">Two</li></ul>
    <output id="chosen"></output>
    <script>
      const input = document.getElementById('who'), options = [...document.querySelectorAll('[role=option]')];
      input.addEventListener('keydown', (event) => {
        const index = options.findIndex((option) => option.id === input.getAttribute('aria-activedescendant'));
        if (event.key === 'ArrowDown') { event.preventDefault(); input.setAttribute('aria-activedescendant', options[Math.min(index + 1, options.length - 1)].id); }
        if (event.key === 'Enter' && index >= 0) document.getElementById('chosen').textContent = options[index].textContent;
      });
    </script>`;
  await fixture(page, async (fixturePage, perform) => {
    const option = (name: string) => locator(`urn:locator:${name}`, "option", name);
    const log = await perform(materialization(keyboard, [
      move("operability:nextStop", locator("urn:locator:recipient", "combobox", "Recipient")),
      move("operability:nextItem", option("One")), move("operability:nextItem", option("Two")), activate(option("Two"))
    ]));
    assert.deepEqual(log.map((entry) => entry.gesture), ["Tab", "ArrowDown", "ArrowDown", "Enter"]);
    assert.equal(await fixturePage.locator("#chosen").textContent(), "Two");
    assert.equal(await fixturePage.evaluate(() => document.activeElement?.id), "who");
  });
});

test("a pointer path points at exactly one object and presses there", async () => {
  await fixture(tabsPage(), async (page, perform) => {
    const log = await perform(materialization(pointer, [move("operability:pointAt", tab("Backlog")), activate(tab("Backlog"))]));
    assert.equal(await shown(page), "Backlog");
    assert.deepEqual(log.map((entry) => entry.gesture), ["pointer-move", "pointer-press"]);
  });
  await fixture(`<button onclick="window.clicks = (window.clicks ?? 0) + 1">Open</button><button onclick="window.clicks = (window.clicks ?? 0) + 1">Open</button>`, async (page, perform) => {
    await assert.rejects(
      perform(materialization(pointer, [move("operability:pointAt", locator("urn:locator:open", "button", "Open")), activate()])),
      /urn:locator:open must match exactly one object; last value: 2 objects match; the runner never chooses one/
    );
    assert.equal(await page.evaluate(() => (window as unknown as { clicks?: number }).clicks), undefined);
  });
});

test("an object covered by another fails the pointer check", async () => {
  const page = `<button style="position:absolute;top:10px;left:10px;width:120px;height:40px">Save</button>
    <div style="position:absolute;top:0;left:0;width:300px;height:100px;background:white" aria-label="Overlay"></div>`;
  await fixture(page, async (_page, perform) => {
    await assert.rejects(perform(materialization(pointer, [move("operability:pointAt", locator("urn:locator:save", "button", "Save")), activate()])), /the pointer must be at urn:locator:save; last value: pointer is at div/);
  });
});

/**
 * Focus is lost, as after a menu closes, so a backward walk starts at the end of the document,
 * where a toast's Close button is a tab stop until the toast expires. `window.expire()` ends it.
 */
const toastPage = `<button onclick="document.getElementById('out').textContent = 'shared'">Share</button>
  <div role="status" id="toast">Saved <button aria-label="Close">x</button></div>
  <div id="out"></div>
  <script>window.expire = () => document.getElementById('toast')?.remove();</script>`;
const share = locator("urn:locator:share", "button", "Share");
const expireToastAfter = async (page: Page, afterMs: number): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, afterMs));
  await page.evaluate(() => (window as unknown as { expire(): void }).expire());
};

test("a walk that starts while a toast is up counts the toast's stop, which is why its count would not be stable", async () => {
  await fixture(toastPage, async (_page, perform) => {
    await assert.rejects(
      perform(materialization(keyboard, [move("operability:previousStop", share)])),
      /MoveStep operability:previousStop via Shift\+Tab from .*; last value: focus is at button "Close", expected urn:locator:share/
    );
  });
});

test("the declared transient interface expires before a focus walk starts, so the walk counts only stable stops", async () => {
  await fixture(toastPage, async (page, perform) => {
    const expiry = expireToastAfter(page, 100);
    const log = await perform(materialization(keyboard, [move("operability:previousStop", share), activate(share)]), defaultPlaywrightKeyboard, parsePlaywrightTransientUi([{ role: "status" }]));
    await expiry;
    assert.deepEqual(log.map((entry) => entry.gesture), ["Shift+Tab", "Space"]);
    assert.equal(await page.locator("#out").textContent(), "shared");
  });
});

test("transient interface that never expires fails the walk and names what is still there", async () => {
  await fixture(toastPage, async (_page, perform) => {
    await assert.rejects(
      perform(materialization(keyboard, [move("operability:previousStop", share)]), defaultPlaywrightKeyboard, parsePlaywrightTransientUi([{ css: "#toast" }, { role: "status" }])),
      /its focus moves start once the transientUi declared for this executor has expired; last value: css "#toast" is still present \(1\)/
    );
  });
});

test("only focus walks wait: activation at the current focus and pointer paths act with the toast up", async () => {
  await fixture(toastPage, async (page, perform) => {
    const transientUi = parsePlaywrightTransientUi([{ role: "status" }]);
    await page.focus("button:has-text('Share')");
    await perform(materialization(keyboard, [activate(share)]), defaultPlaywrightKeyboard, transientUi);
    assert.equal(await page.locator("#out").textContent(), "shared");
    await page.evaluate(() => { document.getElementById("out")!.textContent = ""; });
    await perform(materialization(pointer, [move("operability:pointAt", share), activate(share)]), defaultPlaywrightKeyboard, transientUi);
    assert.equal(await page.locator("#out").textContent(), "shared");
    assert.equal(await page.locator("#toast").count(), 1, "nothing was dismissed");
  });
});

const formPage = (titleTabIndex = "0") => `<label>Title <input id="title" tabindex="${titleTabIndex}"></label><label>Slug <input id="slug"></label>`;

test("text entry types only at a field that focus moves reached", async () => {
  const title = locator("urn:locator:title", "textbox", "Title");
  const reach = () => materialization(textEntry, [move("operability:nextStop", title)]);
  const typeInto = async (page: Page, m?: ResolvedTransitionMaterialization) => {
    const log: Logged[] = [];
    const performer = new PlaywrightStepPerformer({
      page, keyboard: defaultPlaywrightKeyboard, pointer: {}, timeoutMs: 500,
      record: async (command, work) => { let gesture: string | undefined; await work((value) => { gesture = value; }); log.push({ ...command, ...(gesture ? { gesture } : {}) }); }
    });
    if (m) await performer.perform(m);
    await performer.typeAtFocus(await toPlaywrightLocator(page, title), "Overview", "Transition urn:transition:title", m?.id);
    return log;
  };
  await fixture(formPage(), async (page) => {
    const log = await typeInto(page, reach());
    assert.equal(await page.inputValue("#title"), "Overview");
    assert.deepEqual(log.map((entry) => [entry.command, entry.gesture]), [["move", "Tab"], ["text-entry", "type"]]);
  });
  await fixture(formPage("-1"), async (page) => {
    await assert.rejects(typeInto(page, reach()), /focus is at input "Slug", expected urn:locator:title/);
    assert.equal(await page.inputValue("#slug"), "");
  });
  await fixture(formPage(), async (page) => {
    await assert.rejects(typeInto(page), /text entry types at the focused object.*declare focus moves that reach the field; last value: focus is at the document/);
  });
});

test("shortcuts come from aria-keyshortcuts or the Playwright extension, at the current focus", async () => {
  const page = `<button aria-keyshortcuts="Alt+D" id="drafts">Drafts</button><button id="search">Search</button><output id="last"></output>
    <script>document.addEventListener('keydown', (event) => {
      if (event.altKey && event.code === 'KeyD') document.getElementById('last').textContent = 'drafts';
      if (event.ctrlKey && event.key === 'k') document.getElementById('last').textContent = 'search';
    });</script>`;
  await fixture(page, async (fixturePage, perform) => {
    const exposed = await perform(materialization(keyboard, [{ id: "urn:step:shortcut-a", kind: "shortcut", locator: locator("urn:locator:drafts", "button", "Drafts") }]));
    assert.equal(await fixturePage.locator("#last").textContent(), "drafts");
    assert.equal(exposed[0]?.gesture, "Alt+D");
    assert.equal(await fixturePage.evaluate(() => document.activeElement === document.body), true, "a shortcut does not reach its object first");
    await perform(materialization(keyboard, [{ id: "urn:step:shortcut-b", kind: "shortcut", extensions: { "urn:openuji:playwright:shortcut": { keys: "Control+k" } } }]));
    assert.equal(await fixturePage.locator("#last").textContent(), "search");
  });
});

test("a ShortcutStep that names its keys performs those, whatever order the object lists its shortcuts in, and fails where it no longer lists them", async () => {
  const page = `<button aria-keyshortcuts="Alt+D Control+k" id="drafts">Drafts</button><output id="last"></output>
    <script>document.addEventListener('keydown', (event) => {
      if (event.altKey && event.code === 'KeyD') document.getElementById('last').textContent = 'drafts';
      if (event.ctrlKey && event.key === 'k') document.getElementById('last').textContent = 'search';
    });</script>`;
  const named = (keys: string) => materialization(keyboard, [{ id: "urn:step:shortcut", kind: "shortcut", locator: locator("urn:locator:drafts", "button", "Drafts"), extensions: { "urn:openuji:playwright:shortcut": { keys } } }]);
  await fixture(page, async (fixturePage, perform) => {
    await perform(materialization(keyboard, [{ id: "urn:step:shortcut", kind: "shortcut", locator: locator("urn:locator:drafts", "button", "Drafts") }]));
    assert.equal(await fixturePage.locator("#last").textContent(), "drafts", "unnamed, the first it lists");
    await perform(named("Control+k"));
    assert.equal(await fixturePage.locator("#last").textContent(), "search", "named, the one that is meant");
    await assert.rejects(perform(named("Control+j")), /lists Alt\+D Control\+k, and not the Control\+j that the step names/);
  });
});

test("the declared start object is checked before the first step", async () => {
  await fixture(tabsPage(), async (_page, perform) => {
    await assert.rejects(perform(materialization(keyboard, [move("operability:nextItem"), activate()], tab("Drafts"))), /the user must start at tab "Drafts" \(urn:locator:drafts-tab\); last value: focus is at the document/);
  });
});

const heading = (name: string) => [{ id: `urn:obs:${name}`, surfaceId: `urn:surface:${name}`, eventId: "urn:observation-event:presence", requiredInputModalityProfiles: [], locators: [locator(`urn:locator:heading-${name}`, "heading", name[0]!.toUpperCase() + name.slice(1))] }];
const state = (name: string, sequence: number) => ({
  id: `state-${name}`, sequence, kind: "state", actorId: "actor", touchpointId: "touchpoint",
  entry: { id: "entry", stateId: "state-home" }, entryBinding: { id: "entry-binding", value: "tabs" },
  state: { id: `urn:state:${name}` }, surface: { id: `urn:surface:${name}` },
  target: { expectedMatchCount: 1, bindings: heading(name), observation: { stateId: `urn:state:${name}`, surfaceId: `urn:surface:${name}`, expectedMatchCount: 1, bindings: heading(name) } }
});

test("the executor waits for the declared transient interface before it starts a focus walk", async () => {
  const directory = await mkdtemp(join(tmpdir(), "playwright-transient-"));
  after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "toast.html");
  // The toast outlives the walk's first key press by far, and its Close button is the last tab stop.
  await writeFile(file, `<h1 id="title">Home</h1><button onclick="document.getElementById('title').textContent = 'Done'">Share</button>
    <div role="status" id="toast">Saved <button aria-label="Close">x</button></div>
    <script>setTimeout(() => document.getElementById('toast').remove(), 1000)</script>`);
  const client = Object.freeze({ name: "client", resolveEntry: () => Object.freeze({ kind: "url" as const, url: pathToFileURL(file).href }), resolveTransitionValue: () => undefined });
  const walk = materialization(keyboard, [move("operability:previousStop", share), activate(share)]);
  const inputModalityProfiles = [{ id: keyboard, modalities: [{ id: keyboard }] }];
  const transition = {
    ...state("home", 1), id: "share", kind: "transition", transition: { id: "urn:transition", from: "urn:state:home", to: "urn:state:done" },
    from: { id: "urn:state:home", type: "State" }, to: { id: "urn:state:done", type: "State" }, effects: [],
    interaction: { kind: "input", requiredInputModalityProfiles: inputModalityProfiles, materializations: [walk] },
    observation: {
      surface: { id: "urn:surface:share" }, event: { id: "urn:observation-event:select" },
      bindings: [{ id: "urn:obs:share", surfaceId: "urn:surface:share", eventId: "urn:observation-event:select", requiredInputModalityProfiles: inputModalityProfiles, locators: [share] }]
    }
  } as unknown as TransitionPlanOperation;
  const plan = { id: "toast", operations: [state("home", 0), transition, state("done", 2)] } as unknown as JourneyPlan;
  const run = (transientUi?: PlaywrightTransientUi) => runJourney({
    plan,
    inputModes: [{ id: keyboard, selectInputModality: () => ({ inputModeId: keyboard, inputModalityProfile: inputModalityProfiles[0]!, modality: walk.modality, materialization: walk }) }],
    executor: playwrightExecutor({ client, browser, assertionTimeoutMs: 3_000, transientUi })
  });
  const started = Date.now();
  const waited = await run(parsePlaywrightTransientUi([{ role: "status" }]));
  assert.equal(waited.ok, true, JSON.stringify(waited.errors));
  assert.ok(Date.now() - started >= 900, "the walk started only after the toast expired");
  const unwaited = await run();
  assert.equal(unwaited.ok, false, "without the option the walk starts at the toast's Close button");
});

test("the executor runs a selected materialization end to end and records each step", async () => {
  const directory = await mkdtemp(join(tmpdir(), "playwright-materialization-"));
  after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "tabs.html");
  await writeFile(file, tabsPage());
  const client = Object.freeze({ name: "client", resolveEntry: () => Object.freeze({ kind: "url" as const, url: pathToFileURL(file).href }), resolveTransitionValue: () => undefined });
  const keyboardMaterialization = materialization(keyboard, [move("operability:nextStop"), move("operability:nextStop", tab("Home")), move("operability:nextItem", tab("Drafts")), activate(tab("Drafts"))]);
  const pointerMaterialization = materialization(pointer, [move("operability:pointAt", tab("Drafts")), activate()]);
  const inputModalityProfiles = [keyboard, pointer].map((id) => ({ id, modalities: [{ id }] }));
  const transition = {
    ...state("home", 1), id: "select-drafts", kind: "transition", transition: { id: "urn:transition", from: "urn:state:home", to: "urn:state:drafts" },
    from: { id: "urn:state:home", type: "State" }, to: { id: "urn:state:drafts", type: "State" }, effects: [],
    interaction: { kind: "input", requiredInputModalityProfiles: inputModalityProfiles, materializations: [keyboardMaterialization, pointerMaterialization] },
    observation: {
      surface: { id: "urn:surface:select-drafts" }, event: { id: "urn:observation-event:select" },
      bindings: [{ id: "urn:obs:select-drafts", surfaceId: "urn:surface:select-drafts", eventId: "urn:observation-event:select", requiredInputModalityProfiles: inputModalityProfiles, locators: [tab("Drafts")] }]
    }
  } as unknown as TransitionPlanOperation;
  const plan = { id: "tabs", operations: [state("home", 0), transition, state("drafts", 2)] } as unknown as JourneyPlan;
  const actions: JourneyInputAction[] = [];
  const result = await runJourney({
    plan,
    inputModes: [keyboardMaterialization, pointerMaterialization].map((m) => ({
      id: m.modality.id,
      selectInputModality: () => ({ inputModeId: m.modality.id, inputModalityProfile: inputModalityProfiles.find((inputModalityProfile) => inputModalityProfile.id === m.modality.id)!, modality: m.modality, materialization: m })
    })),
    executor: playwrightExecutor({ client, browser, assertionTimeoutMs: 2_000, executionObservers: [{ name: "actions", onAction(action) { actions.push(action); } }] })
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const completed = actions.filter((action) => action.status === "completed");
  assert.deepEqual(completed.map((action) => [action.modalityId, action.command, action.gesture]), [
    [keyboard, "move", "Tab"], [keyboard, "move", "Tab"], [keyboard, "move", "ArrowRight"], [keyboard, "activate", "Enter"],
    [pointer, "move", "pointer-move"], [pointer, "activate", "pointer-press"]
  ]);
  assert.deepEqual(completed.map((action) => action.stepId), [...keyboardMaterialization.steps, ...pointerMaterialization.steps].map((step) => step.id));
  assert.ok(completed.every((action) => action.materializationId === (action.modalityId === keyboard ? keyboardMaterialization.id : pointerMaterialization.id)));
});

/** A Home-to-Drafts tab transition without a Command, run under one input mode that selects `selected`. */
async function runWithoutCommand(declared: ResolvedTransitionMaterialization[], selected: ResolvedTransitionMaterialization, checked = false) {
  const directory = await mkdtemp(join(tmpdir(), "playwright-without-command-"));
  after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "tabs.html");
  await writeFile(file, tabsPage());
  const client = Object.freeze({ name: "client", resolveEntry: () => Object.freeze({ kind: "url" as const, url: pathToFileURL(file).href }), resolveTransitionValue: () => undefined });
  const transition = {
    ...state("home", 1), id: "select-drafts", kind: "transition", transition: { id: "urn:transition", from: "urn:state:home", to: "urn:state:drafts" },
    from: { id: "urn:state:home", type: "State" }, to: { id: "urn:state:drafts", type: "State" }, effects: [],
    interaction: { kind: "input", requiredInputModalityProfiles: [], materializations: declared }
  } as unknown as TransitionPlanOperation;
  const plan = {
    id: "tabs", operations: [state("home", 0), transition, state("drafts", 2)],
    ...(checked ? { checks: [{ id: "focus", kind: "urn:check:focus", at: "state-drafts", target: "select-drafts" }] } : {})
  } as unknown as JourneyPlan;
  const actions: JourneyInputAction[] = [];
  const ready: unknown[] = [];
  const targetFocus: unknown[] = [];
  const result = await runJourney({
    plan,
    inputModes: [{ id: selected.modality.id, selectInputModality: () => ({ inputModeId: selected.modality.id, modality: selected.modality, materialization: selected }) }],
    executor: playwrightExecutor({
      client, browser, assertionTimeoutMs: 2_000,
      executionObservers: [{
        name: "without-command",
        onAction(action) { actions.push(action); },
        async observeOperation(observation) {
          if (observation.stage === "transition-ready") ready.push(observation);
          if (observation.stage === "state-asserted" && observation.operation.id === "state-drafts") targetFocus.push(await observation.targetFocus?.("select-drafts"));
        }
      }]
    })
  });
  return { result, completed: actions.filter((action) => action.status === "completed"), ready, targetFocus };
}

test("a transition without a Command performs exactly its selected materialization, with no Command object to locate", async () => {
  const byKeyboard = materialization(keyboard, [move("operability:nextStop"), move("operability:nextStop", tab("Home")), move("operability:nextItem", tab("Drafts")), activate(tab("Drafts"))]);
  const byPointer = materialization(pointer, [move("operability:pointAt", tab("Drafts")), activate()]);
  const { result, completed, ready } = await runWithoutCommand([byPointer, byKeyboard], byKeyboard);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(completed.map((action) => [action.modalityId, action.command, action.gesture]), [
    [keyboard, "move", "Tab"], [keyboard, "move", "Tab"], [keyboard, "move", "ArrowRight"], [keyboard, "activate", "Enter"]
  ]);
  assert.deepEqual(completed.map((action) => action.stepId), byKeyboard.steps.map((step) => step.id));
  assert.equal(ready.length, 1);
  const [observation] = ready as Array<Record<string, unknown> & { decision: Record<string, unknown> }>;
  assert.equal("locator" in observation!, false, "a transition without a Command has no bound object to observe");
  assert.equal("inputModalityProfile" in observation!.decision, false);
  assert.equal(observation!.decision.materialization, byKeyboard);
});

test("the object an ActivationStep names is the captured activation target of a transition without a Command", async () => {
  const named = materialization(keyboard, [move("operability:nextStop"), move("operability:nextStop", tab("Home")), move("operability:nextItem", tab("Drafts")), activate(tab("Drafts"))]);
  const identified = await runWithoutCommand([named], named, true);
  assert.equal(identified.result.ok, true, JSON.stringify(identified.result.errors));
  assert.deepEqual(identified.targetFocus, [{ status: "focused" }]);

  const unnamed = materialization(keyboard, [move("operability:nextStop"), move("operability:nextStop", tab("Home")), move("operability:nextItem", tab("Drafts")), activate()]);
  const unidentified = await runWithoutCommand([unnamed], unnamed, true);
  assert.equal(unidentified.result.ok, true, JSON.stringify(unidentified.result.errors));
  assert.deepEqual(unidentified.targetFocus, [{
    status: "unknown",
    reason: "the activation step names no object, and the transition declares no observation bindings to identify the activated element"
  }]);
});
