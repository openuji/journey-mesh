// The members of a collection read from real pages: how each is found, which qualifiers it matches, and where a user arrives.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import { keyboardInputModalityId as keyboard, type MemberRecognition, type ResolvedAccessibleLocator, type SelectionRecognition } from "@journey-mesh/execution-model";
import type { RecognizedMembers, RequiredMovement } from "@journey-mesh/plugin";
import { defaultPlaywrightKeyboard } from "../src/index.js";
import { accessibleNavigation } from "../src/materialisation/policies/accessible-navigation.js";
import { PlaywrightMaterialisationProvider } from "../src/materialisation/provider.js";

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

const locator = (id: string, role: string, accessibleName?: string, contexts: readonly ResolvedAccessibleLocator[] = []): ResolvedAccessibleLocator => ({ id, role, ...(accessibleName === undefined ? {} : { accessibleName }), features: [], contexts });
const css = (id: string, selector: string): ResolvedAccessibleLocator => ({ id, features: [], contexts: [], extensions: { "urn:openuji:playwright:css": { selector } } });
const bindingOf = (item: ResolvedAccessibleLocator) => ({ id: `${item.id}:binding`, surfaceId: "urn:surface", eventId: "urn:event", requiredInputModalityProfiles: [], locators: [item] });
const recognition = (members: ResolvedAccessibleLocator, extra: Partial<MemberRecognition> = {}): MemberRecognition => ({
  collection: "urn:collection:test", within: [], members: [bindingOf(members)], qualifiers: [], arrival: false, ...extra
});

const providerFor = (page: Page) => new PlaywrightMaterialisationProvider(
  { policy: accessibleNavigation, options: accessibleNavigation.parse({}) }, { pageFor: async () => ({ page, keyboard: defaultPlaywrightKeyboard, timeoutMs: 500 }) }
);
const target = { id: "item/state", sequence: 0, kind: "state", actorId: "actor", touchpointId: "web", entry: { id: "entry", stateId: "state" } } as never;
const recognized = async (page: Page, asked: MemberRecognition): Promise<RecognizedMembers> => {
  const found = await providerFor(page).recognize(target, asked);
  assert.ok(!("unrecognized" in found), JSON.stringify(found));
  return found;
};

test("members are read in the order the page shows them, and one a declared locator matches alone is named by it", async () => {
  await withPage(`<ul aria-label="Files"><li role="listitem" aria-label="report"></li><li role="listitem" aria-label="notes" data-file-id="notes"></li><li role="listitem" aria-label="memo"></li></ul>`, async (page) => {
    const notes = css("urn:locator:notes-file", '[data-file-id="notes"]');
    const { members, complete, arrival } = await recognized(page, recognition(locator("urn:locator:row", "listitem"), { qualifiers: [notes] }));
    const exact = { "accessible-name-exact": "true" };
    assert.deepEqual(members, [
      { locator: { role: "listitem", accessibleName: "report", features: exact }, matches: { [notes.id]: false } },
      { locator: { declared: notes.id }, matches: { [notes.id]: true } },
      { locator: { role: "listitem", accessibleName: "memo", features: exact }, matches: { [notes.id]: false } }
    ]);
    assert.deepEqual([complete, arrival], [true, undefined]);
  });
});

test("a declared locator that matches several members does not name any of them", async () => {
  await withPage(`<ul><li role="listitem" aria-label="report" class="file"></li><li role="listitem" aria-label="notes" class="file"></li></ul>`, async (page) => {
    const { members } = await recognized(page, recognition(locator("urn:locator:row", "listitem"), { qualifiers: [css("urn:locator:file", ".file")] }));
    assert.deepEqual(members.map(({ locator, matches }) => ["declared" in locator ? locator.declared : locator.accessibleName, matches]), [["report", { "urn:locator:file": true }], ["notes", { "urn:locator:file": true }]]);
  });
});

test("members that cannot be told apart by what a user sees are refused, never guessed", async () => {
  await withPage(`<ul><li role="listitem" aria-label="file"></li><li role="listitem" aria-label="file"></li></ul>`, async (page) => {
    await assert.rejects(providerFor(page).recognize(target, recognition(locator("urn:locator:row", "listitem"))), (error: { failure?: { kind: string; message: string } }) => {
      assert.equal(error.failure?.kind, "recognition");
      assert.match(error.failure!.message, /cannot be told from the others/);
      return true;
    });
  });
});

test("members are looked for within the members around them, and not elsewhere on the page", async () => {
  await withPage(`<ul><li aria-label="notes"><button>Open</button><button>Share</button></li><li aria-label="report"><button>Open</button></li></ul>`, async (page) => {
    const notes = locator("urn:locator:notes", "listitem", "notes");
    const { members } = await recognized(page, recognition(locator("urn:locator:button", "button", undefined, [notes]), { within: [notes] }));
    assert.deepEqual(members.map(({ locator }) => "declared" in locator ? locator.declared : locator.accessibleName), ["Open", "Share"]);
  });
});

test("a page that shows nothing of the collection is reported, and a part that is still loading is not complete", async () => {
  await withPage(`<ul><li role="listitem" aria-label="report"></li></ul>`, async (page) => {
    assert.deepEqual(await providerFor(page).recognize(target, recognition(locator("urn:locator:row", "listitem", "absent"))), { unrecognized: "no member of urn:collection:test is on the page, and nothing on it says that there are none" });
  });
  await withPage(`<div aria-busy="true"><ul><li role="listitem" aria-label="report"></li></ul></div>`, async (page) => {
    assert.equal((await recognized(page, recognition(locator("urn:locator:row", "listitem")))).complete, false);
  });
  await withPage(`<ul><li role="listitem" aria-label="report"></li><li role="listitem" aria-label="notes"></li></ul>`, async (page) => {
    assert.equal((await recognized(page, recognition(locator("urn:locator:row", "listitem")))).complete, true);
  });
});

test("a collection in a member that the page shows, with no member of its own, is empty, whereas a page that shows none of where it lies says nothing", async () => {
  const notes = locator("urn:locator:notes", "listitem", "notes");
  const asked = recognition(locator("urn:locator:button", "button", undefined, [notes]), { within: [notes], arrival: true });
  const answer = (body: string, question = asked) => new Promise<Awaited<ReturnType<ReturnType<typeof providerFor>["recognize"]>>>((resolve, reject) =>
    void withPage(body, async (page) => resolve(await providerFor(page).recognize(target, question))).catch(reject));
  assert.deepEqual(await answer(`<ul><li aria-label="notes"><div role="menu"></div></li></ul>`), { members: [], complete: true }, "recognized empty: no arrival is claimed of it either");
  assert.deepEqual(await answer(`<ul><li aria-label="notes" aria-busy="true"></li></ul>`), { members: [], complete: false }, "a part that is still loading may yet show members");
  assert.deepEqual(await answer(`<ul><li aria-label="report"></li></ul>`), { unrecognized: "no member of urn:collection:test is on the page, and nothing on it says that there are none" });
  assert.ok("unrecognized" in await answer(`<ul></ul>`, recognition(locator("urn:locator:row", "listitem"))), "a collection that lies in no member has nothing around it that was read");
});

/** The movement that opens a menu: the button a user takes. */
const opener: RequiredMovement = {
  id: "open", sequence: 0, actorId: "actor", touchpointId: "web", entry: { id: "entry", stateId: "a" }, kind: "required-movement", segment: "item",
  transition: { id: "urn:open", label: "Open", from: "a", to: "b" }, from: { id: "a", type: "State" }, to: { id: "b", type: "State" }, effects: [],
  requiredInputModalityProfiles: [], sourceStates: ["urn:source"],
  observation: { surface: { id: "urn:surface" }, event: { id: "urn:event" }, bindings: [bindingOf(locator("urn:button:actions", "button", "Actions"))] }
};
/** A menu that opens where a user is meant to arrive, and gives focus to the item `focus` says, or to none. */
const menu = (focus: string) => `<button id="open" aria-haspopup="menu">Actions</button><div role="menu" aria-label="File" hidden>
  <div role="menuitem" tabindex="0">Copy</div><div role="menuitem" tabindex="-1">Move</div><div role="menuitem" tabindex="-1">Rename</div></div>
  <script>const menu = document.querySelector("[role=menu]"); document.getElementById("open").onclick = () => { menu.hidden = false; ${focus} };</script>`;

async function arrivedAt(page: Page, asked: MemberRecognition) {
  const provider = providerFor(page);
  await provider.derive(opener, { canonical: keyboard, fallbacks: [] });
  await page.locator("#open").click();
  const found = await provider.recognize(target, asked);
  assert.ok(!("unrecognized" in found), JSON.stringify(found));
  return found.arrival;
}

test("where a user is meant to arrive is the policy's, and where focus is is what was seen, side by side", async () => {
  const items = recognition(locator("urn:locator:option", "menuitem"), { arrival: true });
  await withPage(menu("menu.children[0].focus();"), async (page) => assert.deepEqual(await arrivedAt(page, items), { intended: 0, focused: 0 }));
  await withPage(menu("menu.children[2].focus();"), async (page) => assert.deepEqual(await arrivedAt(page, items), { intended: 0, focused: 2 }, "an app that moves focus elsewhere is not what the user is meant to find"));
  await withPage(menu(""), async (page) => assert.deepEqual(await arrivedAt(page, items), { intended: 0 }, "no member holds focus"));
});

test("an arrival the policy cannot place at a member is refused, and nothing is guessed from where focus is", async () => {
  await withPage(`<ul><li role="listitem" aria-label="report"></li></ul><button>Other</button>`, async (page) => {
    await page.getByRole("button", { name: "Other" }).focus();
    await assert.rejects(providerFor(page).recognize(target, recognition(locator("urn:locator:row", "listitem"), { arrival: true })), (error: { failure?: { kind: string; message: string } }) => {
      assert.equal(error.failure?.kind, "unknown-intent");
      assert.match(error.failure!.message, /a user is not meant to arrive at a member of urn:collection:test, but at the start of the document/);
      return true;
    });
  });
});

test("the value an object declares for the entry it selects is read from the configured attribute of the one object, and nothing else is read as one", async () => {
  const selection = (item: ResolvedAccessibleLocator): SelectionRecognition => ({ selector: "urn:selector:rename", target: [bindingOf(item)] });
  const rename = locator("urn:locator:rename", "menuitem", "Rename");
  const answer = (body: string, asked: SelectionRecognition = selection(rename), attribute: string | null = "data-entry") => new Promise<unknown>((resolve, reject) =>
    void withPage(body, async (page) => {
      const provider = new PlaywrightMaterialisationProvider({ policy: accessibleNavigation, options: accessibleNavigation.parse({}) }, { pageFor: async () => ({ page, keyboard: defaultPlaywrightKeyboard, timeoutMs: 300 }) }, attribute === null ? {} : { entryBindingAttribute: attribute });
      resolve(await provider.recognizeSelection(target, asked));
    }).catch(reject));
  const menuOf = (attributes: string) => `<div role="menu"><div role="menuitem" ${attributes}>Rename</div><div role="menuitem">Share</div></div>`;
  assert.deepEqual(await answer(menuOf('data-entry="rename-bulk"')), { value: "rename-bulk" });
  assert.deepEqual(await answer(menuOf('data-other="rename-bulk"')), { unrecognized: "the object it is invoked on has no data-entry for the entry that urn:selector:rename selects" });
  assert.deepEqual(await answer(menuOf('data-entry=""')), { unrecognized: "the object it is invoked on has no data-entry for the entry that urn:selector:rename selects" }, "an empty value declares nothing");
  assert.deepEqual(await answer(menuOf('data-entry="rename"'), selection(locator("urn:locator:menuitem", "menuitem"))), { unrecognized: "the object it is invoked on is matched 2 times, and must be matched once for the entry that urn:selector:rename selects" });
  assert.deepEqual(await answer(`<div role="menu"></div>`), { unrecognized: "the object it is invoked on is not on the page for the entry that urn:selector:rename selects" });
  assert.deepEqual(await answer(menuOf('data-entry="rename"'), undefined, null), { unrecognized: "no attribute is configured to read the entry that urn:selector:rename selects from, so nothing on the page declares it" });
});
