import assert from "node:assert/strict";
import test from "node:test";
import { keyboardInputModalityId as keyboard, keyboardTextEntryInputModalityId as textEntry, pointerInputModalityId as pointer } from "@journey-mesh/execution-model";
import { accessibleNavigation as policy, type AccessibleNavigationOptions } from "../src/materialisation/policies/accessible-navigation.js";
import type {
  CanonicalEnd, ExpectedStart, MaterialisedModality, RecognizedObject, RecognizedStop, RecognizedStructure, RecognizedSurface, RecognizedWidget, Unknown
} from "../src/materialisation/policy.js";

// Structures are written out as recognition would report them. The key is the accessible name.
const object = (role: string, name: string, extra: Partial<RecognizedObject> = {}): RecognizedObject => ({ key: name, role, name, focus: "stop", ...extra });
const button = (name: string, extra: Partial<RecognizedObject> = {}) => object("button", name, extra);
const stop = (value: RecognizedObject): RecognizedStop => ({ kind: "object", object: value });
const widget = (role: string, itemRole: string, name: string, items: readonly string[], extra: Partial<RecognizedWidget> = {}): RecognizedWidget => ({
  kind: "widget", container: object(role, name, { focus: "none" }), openers: [],
  items: items.map((item, index) => object(itemRole, item, { focus: index ? "programmatic" : "stop" })), ...extra
});
const opaque = (name: string, reason: string, contents: readonly RecognizedObject[] = []): RecognizedStop => ({ kind: "opaque", container: object("iframe", name), contents, reason });
const page = (stops: readonly RecognizedStop[], extra: Partial<RecognizedSurface> = {}): RecognizedSurface => ({ container: object("document", "", { key: "page", focus: "none" }), stops, openers: [], ...extra });
const modal = (name: string, stops: readonly RecognizedStop[], extra: Partial<RecognizedSurface> = {}): RecognizedSurface => ({ container: object("dialog", name, { focus: "none" }), stops, openers: [], ...extra });
const structure = (...surfaces: [RecognizedSurface, ...RecognizedSurface[]]): RecognizedStructure => ({ surfaces });
const defaults = policy.parse({});

const everyObject = ({ surfaces }: RecognizedStructure) => surfaces.flatMap((surface) => [surface.container, ...surface.stops.flatMap((item) => item.kind === "object" ? [item.object] : [item.container, ...(item.kind === "widget" ? item.items : item.contents)])]);
function named(value: RecognizedStructure, key: string): RecognizedObject {
  const found = everyObject(value).find((item) => item.key === key);
  assert.ok(found, `the structure has no ${key}`);
  return found;
}
const startAt = (value: RecognizedStructure, key?: string): ExpectedStart => key === undefined ? { at: "document" } : { at: "object", object: named(value, key) };

/** The intended steps in short: `nextStop nextStop(Save) activation`, or `? reason`. */
function steps(value: RecognizedStructure, target: string, { start, modality = keyboard, command = true, options = defaults }: { start?: string | Unknown; modality?: MaterialisedModality; command?: boolean; options?: AccessibleNavigationOptions } = {}): string {
  const intent = policy.canonical({ modality, target: named(value, target), command, structure: value, start: typeof start === "object" ? start : startAt(value, start) }, options);
  if ("unknown" in intent) return `? ${intent.unknown}`;
  return intent.steps.map((step) => {
    const at = step.kind === "move" ? step.to : step.on;
    return `${step.kind === "move" ? step.moveKindId.replace("operability:", "") : step.kind}${at ? `(${at.name})` : ""}`;
  }).join(" ");
}

/** The expected start in short: `document`, the object's name, or `? reason`. */
function after(end: CanonicalEnd, value: RecognizedStructure, options = defaults): string {
  const start = policy.startAfter(end, value, options);
  if ("unknown" in start) return `? ${start.unknown}`;
  return start.at === "document" ? "document" : start.object.key;
}
const movement = (before: RecognizedStructure, target: string, shortcut?: true): CanonicalEnd => ({ kind: "movement", target: named(before, target), before, ...(shortcut ? { shortcut } : {}) });

const form = structure(page([stop(object("link", "Skip")), stop(button("Off", { focus: "missing" })), stop(object("textbox", "User")), stop(button("Hidden", { focus: "programmatic" })), stop(button("Save"))]));

test("stops are counted in document order, toward the target from the expected start", () => {
  assert.equal(steps(form, "Save"), "nextStop nextStop nextStop(Save) activation");
  assert.equal(steps(form, "Save", { start: "Skip" }), "nextStop nextStop(Save) activation");
  assert.equal(steps(form, "Skip", { start: "Save" }), "previousStop previousStop(Skip) activation");
  assert.equal(steps(form, "Save", { start: "Save" }), "activation(Save)");
  assert.equal(steps(form, "Save", { start: "Hidden" }), "nextStop(Save) activation", "an object that only a script focuses still has its place");
});

test("text entry needs the focus moves only, and none at the field itself", () => {
  assert.equal(steps(form, "User", { modality: textEntry }), "nextStop nextStop(User)");
  assert.equal(steps(form, "User", { modality: textEntry, start: "User" }), "");
});

test("a pointer points at the object and presses, wherever the user is meant to be", () => {
  assert.equal(steps(form, "Save", { modality: pointer }), "pointAt(Save) activation");
  assert.equal(steps(form, "Hidden", { modality: pointer, start: { unknown: "it is gone" } }), "pointAt(Hidden) activation");
});

test("a control that the product left unfocusable keeps its place when it is the target, and only then", () => {
  assert.equal(steps(form, "Off"), "nextStop nextStop(Off) activation");
  assert.equal(steps(form, "User"), "nextStop nextStop(User) activation");
});

const toolbar = (current?: string) => structure(page([
  stop(button("Before")), widget("tablist", "tab", "Pages", ["Home", "Drafts", "Backlog"], current ? { current } : {}), stop(button("After"))
]));

test("a widget is one stop, entered at its current item or else its first", () => {
  assert.equal(steps(toolbar(), "After"), "nextStop nextStop nextStop(After) activation");
  assert.equal(steps(toolbar(), "Backlog"), "nextStop nextStop nextItem nextItem(Backlog) activation");
  assert.equal(steps(toolbar("Drafts"), "Backlog"), "nextStop nextStop nextItem(Backlog) activation");
  assert.equal(steps(toolbar("Drafts"), "Home", { start: "After" }), "previousStop previousItem(Home) activation");
  assert.equal(steps(toolbar("Drafts"), "Drafts"), "nextStop nextStop(Drafts) activation");
});

test("inside a widget the user moves by items, and one stop move leaves it", () => {
  assert.equal(steps(toolbar(), "Backlog", { start: "Drafts" }), "nextItem(Backlog) activation");
  assert.equal(steps(toolbar(), "Home", { start: "Backlog" }), "previousItem previousItem(Home) activation");
  assert.equal(steps(toolbar(), "After", { start: "Home" }), "nextStop(After) activation");
  assert.equal(steps(toolbar(), "Before", { start: "Backlog" }), "previousStop(Before) activation");
});

test("an override makes every item a stop of its own: one widget, two ways to move in it", () => {
  const menu = structure(page([widget("menu", "menuitem", "Actions", ["Open", "Copy", "Rename"])]));
  const asStops = policy.parse({ overrides: [{ container: { role: "menu", name: "Actions" }, movement: "stops" }] });
  assert.equal(steps(menu, "Rename", { start: "Open" }), "nextItem nextItem(Rename) activation");
  assert.equal(steps(menu, "Rename", { start: "Open", options: asStops }), "nextStop nextStop(Rename) activation");
  // Activating an item chooses it, so a movement that invokes no Command, between the items of a menu, ends at the move.
  assert.equal(steps(menu, "Rename", { start: "Open", command: false }), "nextItem nextItem(Rename)");
  assert.equal(steps(menu, "Rename", { start: "Open", command: false, modality: pointer }), "pointAt(Rename)");
  assert.equal(steps(menu, "Rename", { start: "Rename", command: false }), "", "and a user who is at the item has nothing to do");
  const tabs = structure(page([widget("tablist", "tab", "Views", ["All", "Mine"])]));
  assert.equal(steps(tabs, "Mine", { start: "All", command: false }), "nextItem(Mine) activation", "whereas the activation of a tab is what selects it");
  assert.equal(steps(toolbar(), "After", { options: policy.parse({ overrides: [{ container: { role: "tablist", name: "Pages" }, movement: "stops" }] }) }), "nextStop nextStop nextStop nextStop nextStop(After) activation");
});

test("a combobox enters its listbox with an item move, and the list is no stop", () => {
  const search = structure(page([
    stop(button("Before")), stop(object("combobox", "City")), widget("listbox", "option", "Cities", ["Bonn", "Köln", "Ulm"], { owner: "City" }), stop(button("After"))
  ]));
  assert.equal(steps(search, "Köln", { start: "City" }), "nextItem nextItem(Köln) activation");
  assert.equal(steps(search, "Bonn", { start: "Before" }), "nextStop nextItem(Bonn) activation");
  assert.equal(steps(search, "After", { start: "City" }), "nextStop(After) activation");
  assert.match(steps(search, "After", { start: "Ulm" }), /^\? the expected start is in a widget that stop moves do not leave/);
});

test("the open modal holds the order, and what is behind it has no intended steps", () => {
  const open = structure(page([stop(button("Share"))]), modal("Share file", [stop(object("textbox", "Name")), stop(button("Send"))]));
  assert.equal(steps(open, "Send", { start: "Name" }), "nextStop(Send) activation");
  assert.equal(steps(open, "Name", { start: "Share file" }), "nextStop(Name) activation", "from the dialog itself, its first stop is one move away");
  assert.equal(steps(open, "Share", { start: "Name" }), '? button "Share" is not on the open dialog "Share file", where the user is');
});

test("intent is unknown, with the reason, wherever the order cannot be read", () => {
  const submenu = structure(page([
    widget("menu", "menuitem", "File", ["New", "Export"]), widget("menu", "menuitem", "Export as", ["PDF"], { parent: "File" }), stop(button("After"))
  ]));
  const frames = structure(page([stop(button("Before")), opaque("Ad", "a frame has its own focus order", [button("In grid")]), stop(button("After"))]));
  const plain = structure(page([stop(object("heading", "Title", { focus: "none" }))]));
  for (const [actual, expected] of [
    [steps(form, "Hidden"), /"Hidden" is taken out of the focus order with tabindex="-1"/],
    [steps(plain, "Title"), /heading "Title" is not a control/],
    [steps(frames, "After"), /iframe "Ad" is on the way to button "After": a frame has its own focus order/],
    [steps(frames, "Before", { start: "In grid" }), /iframe "Ad" is on the way/],
    [steps(frames, "In grid"), /button "In grid" is in iframe "Ad": a frame/],
    [steps(submenu, "PDF", { start: "Export" }), /menuitem "PDF" is in the submenu menu "Export as", and the expected start is outside it/],
    [steps(submenu, "File", { start: "After" }), /menu "File" is a whole widget, so the item to move to is not known/],
    [steps(form, "Save", { start: { unknown: "the dialog is gone" } }), /^\? the dialog is gone$/]
  ] as const) assert.match(actual, expected);
  assert.equal(steps(frames, "Before"), "nextStop(Before) activation", "only what lies on the way matters");
});

test("after a loaded entry the user is at the autofocus object, otherwise at the document", () => {
  assert.equal(after({ kind: "entry" }, form), "document");
  assert.equal(after({ kind: "entry" }, structure(page(form.surfaces[0].stops, { autofocus: "User" }))), "User");
  assert.equal(after({ kind: "entry" }, structure(page([]), modal("Welcome", [stop(button("Start"))]))), "Start");
  const reloaded = structure(page(form.surfaces[0].stops, { container: object("document", "", { key: "page 2", focus: "none" }) }));
  assert.equal(after(movement(form, "Save"), reloaded), "document", "a new document starts over, even with the same objects");
});

const menuOpen = structure(page([stop(button("More", { opens: "menu" })), widget("menu", "menuitem", "Actions", ["Copy", "Rename"], { openers: [button("More")] })]));
const menuClosed = structure(page([stop(button("More", { opens: "menu" }))]));
const dialog = (extra: Partial<RecognizedSurface> = {}) => modal("Rename file", [stop(object("textbox", "Name")), stop(button("Cancel")), stop(button("Save"))], { openers: [object("menuitem", "Rename"), button("More")], ...extra });

test("after a modal or widget opens the user is at its autofocus object, its first stop or its entry item", () => {
  assert.equal(after(movement(menuClosed, "More"), menuOpen), "Copy");
  assert.equal(after(movement(menuOpen, "Rename"), structure(menuClosed.surfaces[0], dialog())), "Name");
  assert.equal(after(movement(menuOpen, "Rename"), structure(menuClosed.surfaces[0], dialog({ autofocus: "Save" }))), "Save");
  assert.equal(after(movement(menuOpen, "Rename"), structure(menuClosed.surfaces[0], modal("Empty", []))), "Empty");
  assert.match(after(movement(menuOpen, "Rename"), structure(menuClosed.surfaces[0], modal("Framed", [opaque("Pay", "a frame has its own focus order")]))), /iframe "Pay" comes first/);
  const list = (extra: Partial<RecognizedWidget> = {}) => structure(page([stop(button("Sort", { opens: "listbox" })), widget("listbox", "option", "Order", ["Name", "Date"], { current: "Date", ...extra })]));
  const closed = structure(page([stop(button("Sort", { opens: "listbox" }))]));
  assert.equal(after(movement(closed, "Sort"), list()), "Date");
  assert.equal(after(movement(closed, "Sort"), list({ owner: "Sort" })), "Sort", "a combobox keeps the focus while its list is open");
});

test("an override says where the user is when a container opens", () => {
  const opened = structure(menuClosed.surfaces[0], dialog());
  const focusOn = (role: string, name: string) => policy.parse({ overrides: [{ container: { role: "dialog", name: "Rename file" }, initialFocus: { role, name } }] });
  assert.equal(after(movement(menuOpen, "Rename"), opened, focusOn("button", "Cancel")), "Cancel");
  assert.equal(after(movement(menuOpen, "Rename"), opened, focusOn("dialog", "Rename file")), "Rename file");
  assert.equal(after(movement(menuOpen, "Rename"), opened, focusOn("button", "Close")), '? initialFocus of dialog "Rename file" names button "Close", which matches no object there');
});

test("otherwise the user stays at the object the movement acts on", () => {
  assert.equal(after(movement(form, "Save"), form), "Save");
  const withoutSkip = structure(page(form.surfaces[0].stops.slice(1)));
  assert.equal(after(movement(form, "Save"), withoutSkip), "Save");
});

test("when a surface closes the user is back at the nearest opener that is still there", () => {
  const open = structure(menuClosed.surfaces[0], dialog());
  assert.equal(after(movement(open, "Save"), menuClosed), "More", "the menu that held the opener closed as well");
  assert.equal(after(movement(menuOpen, "Copy"), menuClosed), "More");
  assert.equal(after(movement(open, "Save"), structure(page([stop(button("Other"))]))), '? dialog "Rename file" closed, and what opened it is not there any more');
  assert.equal(after(movement(open, "Save"), structure(menuClosed.surfaces[0], dialog({ stops: [stop(button("Cancel"))] }))), '? button "Save" is not there any more', "its dialog is still open");
});

test("options are checked, and an override that applied to nothing is reported", () => {
  assert.deepEqual(policy.parse({}), { overrides: [], shortcuts: [] });
  const container = { role: "menu", name: "Actions" };
  for (const [options, expected] of [
    [{ wrap: true }, /Unknown option wrap/],
    [{ overrides: {} }, /overrides must be a list/],
    [{ overrides: [{ container }] }, /overrides\[0\] must set movement or initialFocus/],
    [{ overrides: [{ container, movement: "keys" }] }, /overrides\[0\]\.movement must be items or stops/],
    [{ overrides: [{ container: { role: "dialog", name: "Share" }, movement: "stops" }] }, /movement applies to a widget \(tablist, menu, .*not to a dialog/],
    [{ overrides: [{ container: { role: "menu" }, movement: "stops" }] }, /overrides\[0\]\.container\.name must be the accessible name/],
    [{ overrides: [{ container, movement: "stops" }, { container, initialFocus: { role: "menuitem", name: "Copy" } }] }, /overrides name menu "Actions" more than once/],
    [{ shortcuts: {} }, /shortcuts must be a list/],
    [{ shortcuts: [{ role: "button" }] }, /shortcuts\[0\]\.name must be the accessible name/],
    [{ shortcuts: [{ role: "button", name: "Cancel" }, { role: "button", name: "Cancel" }] }, /shortcuts name button "Cancel" more than once/]
  ] as const) assert.throws(() => policy.parse(options), expected);
  const options = policy.parse({ overrides: [{ container, movement: "stops" }, { container: { role: "dialog", name: "Share" }, initialFocus: { role: "button", name: "Send" } }] });
  assert.deepEqual(policy.unusedOptions?.(options, [menuClosed, menuOpen]), ['No dialog "Share" was recognized, so its override applied to nothing']);
});

const closing = (name = "Cancel") => button(name, { shortcuts: ["Escape"] });
const confirm = (extra: Partial<RecognizedObject> = {}) => structure(page([stop(button("More"))]), modal("Rename file", [stop(object("textbox", "Name")), stop(button("Save")), stop(closing()), stop(button("Help", extra))], { openers: [button("More")] }));
const cancels = policy.parse({ shortcuts: [{ role: "button", name: "Cancel" }] });

test("a shortcut is performed only where the configuration names the object, and not because the object exposes one", () => {
  const dialogue = confirm();
  assert.equal(steps(dialogue, "Cancel", { start: "Name" }), "nextStop nextStop(Cancel) activation", "exposed, and not named");
  assert.equal(steps(dialogue, "Cancel", { start: "Name", options: cancels }), "shortcut(Cancel)", "named, so performed where the user is, with no moves to it");
  assert.equal(steps(dialogue, "Cancel", { start: { unknown: "not known" }, options: cancels }), "shortcut(Cancel)", "wherever the user is");
  assert.equal(steps(dialogue, "Cancel", { start: "Name", options: policy.parse({ shortcuts: [{ role: "button", name: "Save" }] }) }), "nextStop nextStop(Cancel) activation", "another object is named");
  assert.equal(steps(confirm(), "Help", { start: "Name", options: policy.parse({ shortcuts: [{ role: "button", name: "Help" }] }) }), '? button "Help" is configured to be taken by its shortcut, and it exposes none', "named, and exposing none");
});

test("of several shortcuts that an object lists, the first is the one that is meant, whatever else the page lists after it", () => {
  const listing = (...shortcuts: string[]) => structure(page([stop(button("More"))]), modal("Rename file", [stop(object("textbox", "Name")), stop(button("Cancel", { shortcuts }))]));
  const keysOf = (value: RecognizedStructure) => {
    const intent = policy.canonical({ modality: keyboard, target: named(value, "Cancel"), command: true, structure: value, start: startAt(value, "Name") }, cancels);
    return "unknown" in intent ? intent.unknown : intent.steps.map((step) => step.kind === "shortcut" ? step.keys : step.kind);
  };
  assert.deepEqual(keysOf(listing("Escape", "Control+W")), ["Escape"]);
  assert.deepEqual(keysOf(listing("Control+W", "Escape")), ["Control+W"], "the order the page lists them in is the selection");
  assert.deepEqual(keysOf(listing("Escape")), ["Escape"]);
});

test("a shortcut is a keyboard way of invoking a Command, and a pointer, text entry and a move between items do not take it", () => {
  const dialogue = confirm();
  assert.equal(steps(dialogue, "Cancel", { options: cancels, modality: pointer }), "pointAt(Cancel) activation");
  assert.equal(steps(dialogue, "Cancel", { start: "Name", options: cancels, modality: textEntry }), "nextStop nextStop(Cancel)");
  assert.equal(steps(dialogue, "Cancel", { start: "Name", options: cancels, command: false }), "nextStop nextStop(Cancel) activation", "a movement that invokes no Command acts at no object");
});

test("after a shortcut the user is where they were, which is not known unless what held the object closed", () => {
  const dialogue = confirm();
  assert.equal(after(movement(dialogue, "Cancel", true), dialogue), '? button "Cancel" was taken by its shortcut, which leaves the user where they were, and that is not known after it');
  assert.equal(after(movement(dialogue, "Cancel", true), structure(page([stop(button("More"))]))), "More", "the dialog closed, so the user is back at what opened it");
  assert.equal(after(movement(dialogue, "Cancel"), dialogue), "Cancel", "taken by moving to it, the user is at it");
});

test("a shortcut that no object was recognized for is reported", () => {
  const options = policy.parse({ shortcuts: [{ role: "button", name: "Cancel" }, { role: "button", name: "Discard" }] });
  assert.deepEqual(policy.unusedOptions?.(options, [confirm()]), ['No button "Discard" was recognized, so its shortcut applied to nothing']);
});

test("the policy changes whenever the same structure and options give other steps", () => {
  assert.equal(policy.version, "2");
});
