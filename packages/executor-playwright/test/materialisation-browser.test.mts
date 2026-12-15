// Recognition, derivation and the fallback search on real pages. What the policy intends is tested without a browser.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import {
  keyboardInputModalityId as keyboard, keyboardTextEntryInputModalityId as typing, pointerInputModalityId as pointer,
  type ResolvedAccessibleLocator, type ResolvedObservationBinding
} from "@journey-mesh/execution-model";
import type { DerivedMaterialisation, RequiredMovement } from "@journey-mesh/plugin";
import { defaultPlaywrightKeyboard } from "../src/index.js";
import { accessibleNavigation } from "../src/materialisation/policies/accessible-navigation.js";
import type { RecognizedObject, RecognizedStop } from "../src/materialisation/policy.js";
import { PlaywrightMaterialisationProvider } from "../src/materialisation/provider.js";
import { PlaywrightRecognition } from "../src/materialisation/recognition.js";

let browser: Browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

async function withPage(body: string, work: (page: Page) => Promise<void>): Promise<void> {
  const page = await browser.newPage();
  try {
    await page.setContent(body);
    await work(page);
  } finally { await page.close(); }
}

const show = ({ role, name, focus }: RecognizedObject) => `${role} ${name || "-"}${focus === "stop" ? "" : ` (${focus})`}`;
const showStop = (stop: RecognizedStop) => stop.kind === "object" ? show(stop.object)
  : `${show(stop.container)}: ${(stop.kind === "widget" ? stop.items : stop.contents).map(show).join(", ")}${stop.kind === "opaque" ? ` | ${stop.reason}` : ""}`;

async function recognize(page: Page) {
  const { structure, position } = await new PlaywrightRecognition(page).recognize(page.locator("#target"), () => []);
  return { ...structure, position, stops: structure.surfaces.map((surface) => surface.stops.map(showStop)) };
}

const locator = (role: string, accessibleName: string, id = `urn:${role}:${accessibleName}`): ResolvedAccessibleLocator => ({ id, role, accessibleName, features: [], contexts: [] });
const binding = (item: ResolvedAccessibleLocator): ResolvedObservationBinding => ({ id: `${item.id}:binding`, surfaceId: "urn:surface", eventId: "urn:event", requiredInputModalityProfiles: [], locators: [item] });
/** A movement that acts on the object a Command's locator names. */
const on = (role: string, name: string): RequiredMovement => ({
  id: name, sequence: 0, actorId: "actor", touchpointId: "web", entry: { id: "entry", stateId: "a" }, kind: "required-movement", segment: "item",
  transition: { id: `urn:${name}`, label: name, from: "a", to: "b" },
  from: { id: "a", type: "State" }, to: { id: "b", type: "State" }, effects: [],
  requiredInputModalityProfiles: [], sourceStates: ["urn:source"],
  observation: { surface: { id: "urn:surface" }, event: { id: "urn:event" }, bindings: [binding(locator(role, name))] }
});
/** A movement without a Command, to a State that an object stands for. */
const to = (role: string, name: string): RequiredMovement => {
  const { observation: _observation, ...movement } = on(role, name);
  const selected = { ...locator(role, name), features: [{ id: "selected", name: "selected", value: "true" }] };
  return {
    ...movement, direction: "forward",
    destination: { expectedMatchCount: 1, bindings: [binding(selected)], observation: { stateId: "b", surfaceId: "urn:surface", expectedMatchCount: 1, bindings: [binding(selected)] } }
  };
};

const providerFor = (page: Page, options: Record<string, unknown> = {}) => new PlaywrightMaterialisationProvider(
  { policy: accessibleNavigation, options: accessibleNavigation.parse(options) }, { pageFor: async () => ({ page, keyboard: defaultPlaywrightKeyboard, timeoutMs: 500 }) }
);
const locatorName = (way: DerivedMaterialisation["start"]) => way && ("declared" in way ? way.declared : `${way.role} ${way.accessibleName}`);
const showWay = ({ modalityId, start, steps }: DerivedMaterialisation) =>
  [modalityId.split(":").at(-1)!, locatorName(start) ?? "-", ...steps.map((step) => [step.kind === "move" ? step.moveKindId.split(":").at(-1) : "activate", locatorName(step.locator)].filter(Boolean).join(" "))];
const reason = (kind: string, message: RegExp) => (error: { failure?: { kind: string; message: string } }) => { assert.equal(error.failure?.kind, kind, String(error)); assert.match(error.failure!.message, message); return true; };

test("the recognized stops are the ones the Tab key takes", async () => {
  await withPage(`<a name="x">Anchor</a><a href="#a">Skip</a><button id="target">Open <b>it</b></button><button disabled>Off</button>
    <div style="display:none"><button>Gone</button></div><div style="visibility:hidden"><button>Unseen</button><button style="visibility:visible">Seen</button></div><div inert><button>Inert</button></div>
    <div style="display:contents"><button>Inlined</button></div><details><summary aria-label="More">More</summary><button>Folded</button></details>
    <label for="n">Name</label><input id="n"><input type="hidden" name="h"><select aria-label="Pick"><option>A</option></select>
    <div role="region" aria-label="Log" style="height:40px;overflow:auto"><p style="height:200px">text</p></div><p contenteditable aria-label="Note">x</p>`, async (page) => {
    const { stops: [stops] } = await recognize(page);
    assert.deepEqual(stops, ["link Skip", "button Open it", "button Seen", "button Inlined", "generic More", "textbox Name", "combobox Pick", "region Log", "generic Note"]);
    const taken: string[] = [];
    for (const _stop of stops!) {
      await page.keyboard.press("Tab");
      taken.push(await page.evaluate(() => document.activeElement!.getAttribute("aria-label") ?? (document.activeElement as HTMLElement).innerText) || "Name");
    }
    assert.deepEqual(taken, ["Skip", "Open it", "Seen", "Inlined", "More", "Name", "Pick", "Log", "Note"]);
  });
});

test("focus follows slots and open shadow roots", async () => {
  await withPage(`<my-card><button slot="end">Last</button><button id="target">First</button></my-card>
    <script>customElements.define("my-card", class extends HTMLElement {
      constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = '<slot></slot><button>Middle</button><slot name="end"></slot>'; }
    });</script>`, async (page) => {
    assert.deepEqual((await recognize(page)).stops, [["button First", "button Middle", "button Last"]]);
  });
});

test("widgets hold their items, whatever the product made focusable", async () => {
  await withPage(`<div role="menu" aria-label="Actions"><div role="none"><div role="menuitem" tabindex="0" id="target" aria-haspopup="true">Share</div>
      <div role="menu" aria-label="Share with"><div role="menuitem">Team</div></div></div><div role="menuitem" tabindex="-1">Rename</div></div>
    <div role="tablist" aria-label="Views"><button role="tab">All</button><button role="tab" aria-selected="true">Mine</button></div>
    <fieldset><legend>Size</legend><label><input type="radio" name="size">S</label><label><input type="radio" name="size" checked>M</label></fieldset>
    <input role="combobox" aria-label="Fruit" aria-controls="fruit"><ul role="listbox" aria-label="Fruits" id="fruit"><li role="option">Apple</li></ul>
    <div role="button">Broken</div>`, async (page) => {
    const { surfaces: [surface], stops } = await recognize(page);
    assert.deepEqual(stops, [[
      "menu Actions (none): menuitem Share, menuitem Rename (programmatic)", "menu Share with (none): menuitem Team (missing)", "tablist Views (none): tab All, tab Mine",
      "radiogroup Size (none): radio S, radio M", "combobox Fruit", "listbox Fruits (none): option Apple (missing)", "button Broken (missing)"
    ]]);
    const [actions, shared, views, sizes, fruit, fruits] = surface!.stops;
    assert.ok(actions!.kind === "widget" && shared!.kind === "widget" && views!.kind === "widget" && sizes!.kind === "widget" && fruit!.kind === "object" && fruits!.kind === "widget");
    assert.equal(actions.items[0]!.opens, "menu");
    assert.equal(shared.parent, actions.container.key);
    assert.equal(views.current, views.items[1]!.key);
    assert.equal(sizes.current, sizes.items[1]!.key);
    assert.equal(fruits.owner, fruit.object.key);
    assert.equal(actions.current, undefined);
  });
});

test("what cannot be read is reported and never guessed", async () => {
  await withPage(`<button id="target">Open</button><iframe title="Map" srcdoc="<button>x</button>"></iframe><iframe title="Skipped" tabindex="-1"></iframe>
    <table role="grid" aria-label="Days"><tr><td><button>1</button></td></tr></table><table role="grid" aria-label="Plain"><tr><td>1</td></tr></table>
    <input type="date" aria-label="Due"><x-sealed style="display:block;height:9px"></x-sealed>
    <script>customElements.define("x-sealed", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "closed" }).innerHTML = "<button>in</button>"; } });</script>`, async (page) => {
    assert.deepEqual((await recognize(page)).stops, [[
      "button Open", "iframe Map (none):  | the focus order inside a frame is not read",
      "grid Days (none): button 1 | how to move in this widget pattern is not known", "textbox Due:  | the browser puts several stops of its own in it",
      "generic - (none):  | it may hold a closed shadow root"
    ]]);
  });
});

test("modals are surfaces of their own, and the topmost is the last", async () => {
  await withPage(`<button>Behind</button><dialog aria-label="Native"><button autofocus id="target">Yes</button></dialog>
    <div role="dialog" aria-modal="true" aria-labelledby="t"><h2 id="t">Rename file</h2><input aria-label="Name"></div><div role="dialog" aria-label="Beside"><button>Non-modal</button></div>
    <script>document.querySelector("dialog").showModal();</script>`, async (page) => {
    const { surfaces, stops, position } = await recognize(page);
    assert.deepEqual(surfaces.map(({ container }) => `${container.role} ${container.name}`), ["document ", "dialog Rename file", "dialog Native"]);
    assert.deepEqual(stops, [["button Behind", "button Non-modal"], ["textbox Name"], ["button Yes"]]);
    assert.equal(position?.name, "Yes");
    const [only] = surfaces[2]!.stops;
    assert.ok(only!.kind === "object");
    assert.equal(surfaces[2]!.autofocus, only.object.key);
  });
});

test("the names are those that locators match exactly", async () => {
  await withPage(`<button>  Save <span>as</span><br>copy </button><button aria-label="Close"><i>x</i></button><button><img alt="Print"> now</button>
    <button aria-labelledby="one two">ignored</button><span id="one" hidden>Delete</span><span id="two">file</span><input type="submit"><input type="button" value="Go">
    <label>Mail <input></label><input placeholder="Search"><button title="Help"></button><a href="#x">A<div>block</div>B</a><button class="icon">Star</button>
    <button>Vis<span style="display:none">not</span><span aria-hidden="true">not</span>ible</button><h1 id="target">Title</h1>
    <style>.icon::before { content: "★ "; }</style>`, async (page) => {
    const { surfaces: [surface] } = await recognize(page);
    const objects = surface!.stops.map((stop) => { assert.ok(stop.kind === "object"); return stop.object; });
    assert.deepEqual(objects.map(({ name }) => name), ["Save as copy", "Close", "Print now", "Delete file", "Submit", "Go", "Mail", "Search", "Help", "A block B", "★ Star", "Vis ible", "Title"]);
    for (const { role, name } of objects) assert.equal(await page.getByRole(role as "button", { name, exact: true }).count(), 1, `${role} ${name}`);
  });
});

test("the shortcuts an object advertises are read from aria-keyshortcuts", async () => {
  await withPage(`<button>Plain</button><button aria-keyshortcuts="Escape">Cancel</button><button aria-keyshortcuts=" Control+S   Alt+S ">Save</button>`, async (page) => {
    const { surfaces: [surface] } = await recognize(page);
    const objects = surface!.stops.map((stop) => { assert.ok(stop.kind === "object"); return stop.object; });
    assert.deepEqual(objects.map(({ name, shortcuts }) => [name, shortcuts]), [["Plain", undefined], ["Cancel", ["Escape"]], ["Save", ["Control+S", "Alt+S"]]]);
  });
});

test("an object keeps its key for as long as its element and its document live", async () => {
  await withPage(`<button id="target">One</button>`, async (page) => {
    const recognition = new PlaywrightRecognition(page);
    const read = async () => (await recognition.recognize(page.locator("#target"), () => [])).targets[0]!.key;
    const first = await read();
    await page.evaluate(() => { document.body.prepend(document.createElement("input")); document.getElementById("target")!.textContent = "Two"; });
    assert.equal(await read(), first);
    await page.locator("#target").focus();
    assert.equal(await recognition.focusedKey("object"), first);
    await page.goto("about:blank");
    await page.setContent(`<button id="target">One</button>`);
    assert.notEqual(await read(), first);
  });
});

const menu = (keys = "") => `<button id="open" aria-haspopup="menu">Actions</button><button>Other</button><div role="menu" aria-label="File" hidden>
    <div role="menuitem" tabindex="0">Copy</div><div role="menuitem" tabindex="-1">Move</div><div role="menuitem" tabindex="-1">Rename</div></div>
  <div role="dialog" aria-modal="true" aria-label="Rename file" hidden><input aria-label="Name"><button>Save</button><button>Cancel</button></div>
  <script>
    const menu = document.querySelector("[role=menu]"), items = [...menu.children], dialog = document.querySelector("[role=dialog]");
    document.getElementById("open").onclick = () => { menu.hidden = false; items[0].focus(); };
    items[2].onclick = () => { menu.hidden = true; dialog.hidden = false; };
    items[2].onkeydown = (event) => { if (event.key === "Enter") { items[2].click(); dialog.querySelector("input").focus(); event.preventDefault(); } };
    dialog.children[1].onclick = dialog.children[2].onclick = () => { dialog.hidden = true; };
    ${keys}
  </script>`;
const arrows = `menu.addEventListener("keydown", (event) => { if (event.key === "ArrowDown") items[(items.indexOf(event.target) + 1) % 3].focus(); if (event.key === "ArrowUp") items[(items.indexOf(event.target) + 2) % 3].focus(); });`;

test("ways are derived for the whole path from the intended starts, whatever was observed", async () => {
  await withPage(menu(), async (page) => {
    const provider = providerFor(page);
    const derive = async (movement: RequiredMovement) => {
      const { ways, ...positions } = await provider.derive(movement, { canonical: keyboard, fallbacks: [pointer] });
      return { canonical: showWay(ways!.canonical), fallbacks: ways!.fallbacks.map(showWay), ...positions };
    };
    assert.deepEqual(await derive(on("button", "Actions")), {
      canonical: ["keyboard", "-", "nextStop urn:button:Actions", "activate"], fallbacks: [["pointer", "-", "pointAt urn:button:Actions", "activate"]],
      expectedStart: "the start of the document", actualPosition: "the document, where no object has focus"
    });
    await page.locator("#open").click();
    assert.deepEqual(await derive(on("menuitem", "Rename")), {
      canonical: ["keyboard", "menuitem Copy", "nextItem", "nextItem urn:menuitem:Rename", "activate"], fallbacks: [["pointer", "-", "pointAt urn:menuitem:Rename", "activate"]],
      expectedStart: 'menuitem "Copy"', actualPosition: 'menuitem "Copy"'
    });
    await page.getByRole("menuitem", { name: "Rename" }).click();
    assert.deepEqual(await derive(on("button", "Save")), {
      canonical: ["keyboard", "textbox Name", "nextStop urn:button:Save", "activate"], fallbacks: [["pointer", "-", "pointAt urn:button:Save", "activate"]],
      expectedStart: 'textbox "Name"', actualPosition: "the document, where no object has focus"
    });
    await page.getByRole("button", { name: "Save" }).click();
    const last = await derive(on("button", "Other"));
    assert.deepEqual([last.canonical, last.expectedStart], [["keyboard", "urn:button:Actions", "nextStop urn:button:Other", "activate"], 'button "Actions"'], "the dialog closed, so the user is back at what opened the menu that opened it");
  });
});

test("the same control in several members is named inside the member that the movement lies in, by its authored locator and by its role and name", async () => {
  const row = (name: string) => `<div role="listitem" aria-label="${name}" data-file-id="${name}"><button>Actions</button><div role="menu" aria-label="Options"><button role="menuitem">Open</button><button role="menuitem">Rename</button></div></div>`;
  await withPage(`<div role="list" aria-label="Files">${row("notes")}${row("report")}</div>`, async (page) => {
    const member = (name: string): ResolvedAccessibleLocator => ({ id: `urn:locator:${name}-file`, role: "listitem", accessibleName: name, features: [], contexts: [] });
    const within = ({ steps, start }: DerivedMaterialisation) => [start, ...steps.map((step) => step.locator)].map((item) => item?.within?.map(({ id }) => id));
    for (const name of ["notes", "report"]) {
      // The action of a file is found by an authored locator that was lowered inside the file, and a menu item by its role and name inside the file's menu.
      const action = on("button", "Actions");
      const lowered = { ...action, observation: { ...action.observation!, bindings: [binding({ ...locator("button", "Actions"), contexts: [member(name)] })] }, sourceLocator: { locator: member(name), within: [] } };
      const { ways } = await providerFor(page).derive(lowered, { canonical: pointer, fallbacks: [] });
      assert.deepEqual(within(ways!.canonical), [undefined, [`urn:locator:${name}-file`], undefined], "pointing is inside the file, and pressing is where it points");
      assert.deepEqual(ways!.canonical.steps[0]!.locator && "declared" in ways!.canonical.steps[0]!.locator && ways!.canonical.steps[0]!.locator.declared, "urn:button:Actions");

      const rename = { ...on("menuitem", "Rename"), sourceLocator: { locator: { ...locator("menuitem", "Open"), id: "urn:journey-mesh:member:options:Open" }, within: [member(name)] } };
      const bound = { ...rename, observation: { ...rename.observation!, bindings: [binding({ ...locator("menuitem", "Rename"), contexts: [member(name)] })] } };
      const { ways: renaming } = await providerFor(page).derive(bound, { canonical: pointer, fallbacks: [] });
      assert.deepEqual(within(renaming!.canonical), [undefined, [`urn:locator:${name}-file`], undefined], "inside the file, and not inside the member Open, which holds no Rename");
    }
    // Without the members around it, the same control is two, and no locator names either.
    await assert.rejects(providerFor(page).derive(on("button", "Actions"), { canonical: pointer, fallbacks: [] }), reason("recognition", /was not recognized: Expected locator count 1; last value: count:2/));
  });
});

test("a pointer way is continued by keyboard only from an object a locator can name", async () => {
  await withPage(`<button>Before</button><button>Same</button><button>Same</button><button>Go</button>`, async (page) => {
    const fallbacksAt = async (index?: number) => {
      if (index !== undefined) await page.locator("button").nth(index).focus();
      const { ways } = await providerFor(page).derive(on("button", "Go"), { canonical: pointer, fallbacks: [keyboard, typing] });
      return ways!.fallbacks.map(showWay);
    };
    assert.deepEqual(await fallbacksAt(), [], "no locator names the document");
    assert.deepEqual(await fallbacksAt(1), [], "nor one of two objects with the same name");
    assert.deepEqual(await fallbacksAt(0), [
      ["keyboard", "button Before", "nextStop", "nextStop", "nextStop urn:button:Go", "activate"], ["keyboard-text-entry", "button Before", "nextStop", "nextStop", "nextStop urn:button:Go"]
    ]);
  });
});

test("typing into the field the user is at needs no steps, so nothing is written for it", async () => {
  await withPage(`<div role="dialog" aria-modal="true" aria-label="Rename"><input aria-label="Name"><input aria-label="Note"></div>`, async (page) => {
    const provider = providerFor(page);
    assert.deepEqual(await provider.derive(on("textbox", "Name"), { canonical: typing, fallbacks: [] }), { expectedStart: 'textbox "Name"', actualPosition: "the document, where no object has focus" });
    const { ways } = await provider.derive(on("textbox", "Note"), { canonical: typing, fallbacks: [] });
    assert.deepEqual(showWay(ways!.canonical), ["keyboard-text-entry", "urn:textbox:Name", "nextStop urn:textbox:Note"]);
  });
});

test("a movement without a Command is derived between the items of one widget only", async () => {
  await withPage(`<div role="tablist"><button role="tab" aria-selected="true">All</button><button role="tab" tabindex="-1">Mine</button></div><a href="#x">Elsewhere</a>`, async (page) => {
    const { ways } = await providerFor(page).derive(to("tab", "Mine"), { canonical: keyboard, fallbacks: [] });
    assert.deepEqual(showWay(ways!.canonical), ["keyboard", "-", "nextStop", "nextItem tab Mine", "activate"], "its State being selected is not part of the locator");
    await assert.rejects(providerFor(page).derive(to("link", "Elsewhere"), { canonical: keyboard, fallbacks: [] }), reason("unresolved-structure", /link "Elsewhere" is not an item of a recognized widget/));
    const { destination: _destination, ...unobserved } = to("tab", "Mine");
    await assert.rejects(providerFor(page).derive(unobserved, { canonical: keyboard, fallbacks: [] }), reason("unresolved-structure", /Mine \(urn:Mine\): nothing in the model says which object/));
  });
});

test("every reason for deriving nothing is named with its kind and its movement", async () => {
  await withPage(`<button>Twice</button><button>Twice</button><div tabindex="-1" role="button">Skipped</div><button id="gone" onclick="this.remove()">Once</button><button>Next</button><button>Next</button><button>Last</button>`, async (page) => {
    const derive = (name: string, modality: string = keyboard, provider = providerFor(page)) => provider.derive(on("button", name), { canonical: modality, fallbacks: [] });
    await assert.rejects(derive("Missing"), reason("recognition", /^Missing \(urn:Missing\): the object it acts on was not recognized: .*count:0/));
    await assert.rejects(derive("Twice"), reason("recognition", /count:2/));
    await assert.rejects(derive("Skipped"), reason("unknown-intent", /the intended way is not known: button "Skipped" is taken out of the focus order/));
    await assert.rejects(derive("Last", "urn:openuji:input:touch"), reason("unsupported-interaction", /Playwright derives no way through urn:openuji:input:touch/));
    const provider = providerFor(page);
    await derive("Once", keyboard, provider);
    await page.locator("#gone").click();
    await assert.rejects(derive("Last", keyboard, provider), reason("unknown-intent", /where the user is after Once \(urn:Once\) is not known, because button "Once" is not there any more/));
    assert.equal((await derive("Last", pointer, provider)).expectedStart.startsWith("unknown: "), true, "the pointer does not depend on it");
  });
  await withPage(`<div role="dialog" aria-modal="true" aria-label="Files"><button autofocus>Next</button><button>Next</button><button>Last</button></div>`, async (page) => {
    await assert.rejects(providerFor(page).derive(on("button", "Last"), { canonical: keyboard, fallbacks: [] }), reason("recognition", /no locator can name button "Next"/));
  });
});

const searchIn = (body: string, prepare: (page: Page) => Promise<void>, movement: RequiredMovement, modality: string = keyboard) => new Promise<string[] | string>((resolve, reject) => {
  withPage(body, async (page) => {
    const provider = providerFor(page);
    await prepare(page);
    await provider.derive(movement, { canonical: modality, fallbacks: [] });
    const before = await page.evaluate(() => document.activeElement!.outerHTML);
    const way = await provider.search(movement, modality);
    if ("found" in way) assert.equal(await page.evaluate(() => document.activeElement!.outerHTML), before, "the search comes back to where it started");
    resolve("found" in way ? showWay(way.found) : way.none);
  }).catch(reject);
});

test("the search finds another way through the same modality, from where the user is", async () => {
  const dialog = `<div role="dialog" aria-modal="true" aria-label="Rename"><input aria-label="Name"><button>Save</button><button>Cancel</button></div>`;
  const at = (selector: string) => (page: Page) => page.locator(selector).focus();
  assert.deepEqual(await searchIn(dialog, at("text=Cancel"), on("button", "Save")), ["keyboard", "button Cancel", "nextStop", "nextStop", "nextStop urn:button:Save", "activate"], "Tab goes round");
  assert.deepEqual(await searchIn(dialog.replace("<input", `<input onkeydown="if (event.key === 'Tab' && !event.shiftKey) event.preventDefault()"`), at("text=Cancel"), on("button", "Save")),
    ["keyboard", "button Cancel", "previousStop urn:button:Save", "activate"], "and the other way when it does not");
  assert.deepEqual(await searchIn(menu().replaceAll(`tabindex="-1"`, `tabindex="0"`), (page) => page.locator("#open").click(), on("menuitem", "Rename")),
    ["keyboard", "menuitem Copy", "nextStop", "nextStop urn:menuitem:Rename", "activate"], "items that arrow keys do not reach may be stops");
  assert.deepEqual(await searchIn(menu(arrows), (page) => page.locator("#open").focus(), on("button", "Actions")), ["keyboard", "urn:button:Actions", "activate urn:button:Actions"]);
  assert.deepEqual(await searchIn(dialog.replace("<button>Save", `<input aria-label="Note"><button>Save`), at("text=Save"), on("textbox", "Note"), typing), ["keyboard-text-entry", "button Save", "nextStop", "nextStop", "nextStop", "nextStop urn:textbox:Note"]);
});

test("the search finds nothing that it could not repeat, or that may have changed the application", async () => {
  const open = (page: Page) => page.locator("#open").click();
  assert.match(await searchIn(menu(), open, on("menuitem", "Rename")) as string, /no moves from menuitem "Copy" lead to menuitem "Rename"/);
  assert.match(await searchIn(menu(), async () => {}, on("button", "Other")) as string, /no locator can name where the user is \(at no object\)/);
  assert.match(await searchIn(menu(arrows), (page) => page.locator("#open").focus(), on("button", "Other"), pointer) as string, /one way only/);
  const counting = `items[1].onfocus = () => { items[1].setAttribute("aria-label", "Seen"); };`;
  assert.match(await searchIn(menu(arrows + counting), open, on("menuitem", "Rename")) as string, /the application may have changed: objects on the page changed/);
  const oneWay = `menu.addEventListener("keydown", (event) => { if (event.key === "ArrowDown") items[2].focus(); });`;
  assert.match(await searchIn(menu(oneWay), open, on("menuitem", "Rename")) as string, /focus did not come back to menuitem "Copy"/);
});

test("options that applied to nothing are reported after the session", async () => {
  await withPage(`<div role="menu" aria-label="File"><div role="menuitem" tabindex="0">Open</div></div>`, async (page) => {
    const provider = providerFor(page, { overrides: ["File", "Edit"].map((name) => ({ container: { role: "menu", name }, movement: "stops" })) });
    await provider.derive(on("menuitem", "Open"), { canonical: keyboard, fallbacks: [] });
    assert.deepEqual(provider.unusedOptions(), ['No menu "Edit" was recognized, so its override applied to nothing']);
  });
});
