import type { ElementHandle, JSHandle, Locator, Page } from "playwright";
import { PlaywrightFocus } from "../focus.js";
import { withElementHandles } from "../locators.js";
import { compositeContainers, compositeWidgetRoles } from "../widgets.js";
import type { RecognizedObject, RecognizedStop, RecognizedStructure, RecognizedSurface, RecognizedWidget } from "./policy.js";

/**
 * Reads a page as the structure an interaction policy reasons about. It sends no input and changes nothing on
 * the page. What it cannot read it reports as such, so that no policy takes a guess for the structure.
 */

type Vocabulary = Readonly<{
  /** The role of a native element without a declared one; the first selector that matches decides. */
  nativeRoles: readonly (readonly [selector: string, role: string])[];
  /** Why the focus order inside an element cannot be read. */
  unread: readonly (readonly [selector: string, reason: string])[];
  focusable: string;
  controls: readonly string[];
  widgets: readonly string[];
  namedByContent: readonly string[];
}>;

const focusable = 'a[href],area[href],button,input:not([type="hidden"]),select,textarea,details>summary:first-of-type,[contenteditable]:not([contenteditable="false"])';
const itemRoles = Object.keys(compositeContainers);

const vocabulary: Vocabulary = {
  nativeRoles: [
    ["a[href],area[href]", "link"],
    ['button,input:is([type="button"],[type="submit"],[type="reset"],[type="image"],[type="file"])', "button"],
    ['input[type="checkbox"]', "checkbox"], ['input[type="radio"]', "radio"], ['input[type="range"]', "slider"], ['input[type="number"]', "spinbutton"],
    ["input[list]", "combobox"], ['input[type="search"]', "searchbox"], ["input,textarea", "textbox"],
    ['select[multiple],select[size]:not([size="1"])', "listbox"], ["select", "combobox"],
    ["dialog", "dialog"], ["iframe,frame", "iframe"], ["fieldset", "group"], ["h1,h2,h3,h4,h5,h6", "heading"], ["img", "img"]
  ],
  unread: [
    ['iframe:not([tabindex^="-"]),frame,object,embed', "the focus order inside a frame is not read"],
    ['audio[controls],video[controls],input:is([type="date"],[type="time"],[type="datetime-local"],[type="month"],[type="week"])', "the browser puts several stops of its own in it"],
    [`:is([role="grid"],[role="toolbar"],[role="treegrid"]:not(:has([role="treeitem"]))):is([tabindex],:has(${focusable},[tabindex]))`, "how to move in this widget pattern is not known"]
  ],
  focusable,
  controls: [...itemRoles, "button", "checkbox", "combobox", "link", "searchbox", "slider", "spinbutton", "switch", "textbox"],
  widgets: [...compositeWidgetRoles],
  namedByContent: [...itemRoles, "button", "cell", "checkbox", "columnheader", "gridcell", "heading", "link", "row", "rowheader", "switch", "tooltip"]
};

/** An object as the page reports it. Objects come in the order of the flat tree, which is the order focus follows. */
type PageObject = RecognizedObject & Readonly<{
  /** The keys of the widgets, modals and unread elements around it, innermost first. */
  within: readonly string[];
  id: string;
  /** The ids of the elements it controls or owns. */
  controls: readonly string[];
  widget: boolean;
  modal?: "declared" | "top-layer";
  autofocus: boolean;
  current: boolean;
  unread?: string;
  /** The group that a native radio button forms with the others of its name. */
  radios?: RecognizedObject;
}>;
type PageReading = Readonly<{ document: string; objects: readonly PageObject[]; targets: readonly string[]; position?: RecognizedObject }>;

/** Keys for the elements of one document. The page cannot see it, and an element keeps its key for as long as it lives. */
type Registry = { readonly keys: WeakMap<Element, string>; next: number };
type ReadingRequest = Readonly<{ registry: Registry; targets: readonly Node[]; position: Element | null; vocabulary: Vocabulary }>;

/** Page function: self-contained. Its helpers are methods, because a named inner function would not serialize into the page. */
const readPage = ({ registry, targets, position, vocabulary }: ReadingRequest): PageReading => {
  const objects: PageObject[] = [];
  const dom = {
    keyOf(element: Element): string {
      const known = registry.keys.get(element);
      if (known) return known;
      const key = `${performance.timeOrigin}/${registry.next++}`;
      registry.keys.set(element, key);
      return key;
    },
    nodesIn(element: Element): readonly Node[] {
      if (element.shadowRoot) return [...element.shadowRoot.childNodes];
      const assigned = element instanceof HTMLSlotElement ? element.assignedNodes({ flatten: true }) : [];
      return assigned.length ? assigned : [...element.childNodes];
    },
    ids(element: Element, attribute: string): readonly string[] {
      return (element.getAttribute(attribute) ?? "").split(/\s+/).filter(Boolean);
    },
    isLeftOut(element: Element): boolean {
      if (element.getAttribute("aria-hidden") === "true" || (element as HTMLElement).inert) return true;
      return getComputedStyle(element).display !== "contents" && !element.checkVisibility();
    },
    isVisible(element: Element): boolean {
      return getComputedStyle(element).visibility === "visible";
    },

    roleOf(element: Element): string {
      const declared = dom.ids(element, "role")[0]?.toLowerCase();
      if (declared && declared !== "none" && declared !== "presentation") return declared;
      return vocabulary.nativeRoles.find(([selector]) => element.matches(selector))?.[1] ?? "generic";
    },
    /** Browsers put a scrolling area that holds nothing focusable into the focus order itself. */
    isScrollStop(element: Element): boolean {
      if (element === document.body || element === document.documentElement || element.querySelector(`${vocabulary.focusable},[tabindex]`)) return false;
      const { overflowX, overflowY } = getComputedStyle(element);
      return (/auto|scroll/.test(overflowY) && element.scrollHeight > element.clientHeight) || (/auto|scroll/.test(overflowX) && element.scrollWidth > element.clientWidth);
    },
    focusOf(element: Element, role: string): RecognizedObject["focus"] {
      if (element.hasAttribute("tabindex")) return (element as HTMLElement).tabIndex < 0 ? "programmatic" : "stop";
      if (element.matches(vocabulary.focusable) || dom.isScrollStop(element)) return "stop";
      return vocabulary.controls.includes(role) ? "missing" : "none";
    },

    /** The accessible name, as far as a locator can be made from it. Every generated locator is checked against the page. */
    nameOf(element: Element, role: string): string {
      const root = element.getRootNode() as Document | ShadowRoot;
      const labelled = dom.ids(element, "aria-labelledby").map((id) => root.getElementById(id)).filter((item) => item !== null);
      for (const text of [
        labelled.map(dom.contentOf).join(" "), element.getAttribute("aria-label"), dom.nativeNameOf(element),
        vocabulary.namedByContent.includes(role) ? dom.contentOf(element) : "", element.getAttribute("title"), element.getAttribute("placeholder")
      ]) {
        const name = (text ?? "").replace(/[​­]/g, "").replace(/\s+/g, " ").trim();
        if (name) return name;
      }
      return "";
    },
    nativeNameOf(element: Element): string | null {
      if (element.matches('input:is([type="button"],[type="submit"],[type="reset"])')) {
        const { type, value } = element as HTMLInputElement;
        return value || (type === "submit" ? "Submit" : type === "reset" ? "Reset" : "");
      }
      if (element.matches('img,area,input[type="image"]')) return element.getAttribute("alt");
      if (element.matches("fieldset")) return [...element.children].filter((child) => child.matches("legend")).slice(0, 1).map(dom.contentOf).join("");
      return [...(element as HTMLInputElement).labels ?? []].map(dom.contentOf).join(" ");
    },
    contentOf(element: Element): string {
      const generated = ["::before", "::after"].map((pseudo) => /^"(.*)"$/.exec(getComputedStyle(element, pseudo).content)?.[1] ?? "");
      return [generated[0], ...dom.nodesIn(element).map(dom.textOf), generated[1]].join("");
    },
    textOf(node: Node): string {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
      if (!(node instanceof Element)) return "";
      const isSilent = node.matches("input,select,textarea") || dom.isLeftOut(node) || !dom.isVisible(node);
      const text = isSilent ? "" : node.getAttribute("aria-label") ?? (node.matches("img") ? node.getAttribute("alt") : dom.contentOf(node)) ?? "";
      // As Playwright matches names: whatever is not inline separates words, even when it is hidden.
      return getComputedStyle(node).display === "inline" && !node.matches("br") ? text : ` ${text} `;
    },

    describe(element: Element): RecognizedObject {
      const role = dom.roleOf(element);
      const popup = element.getAttribute("aria-haspopup"), shortcuts = dom.ids(element, "aria-keyshortcuts");
      return {
        key: dom.keyOf(element), role, name: dom.nameOf(element, role), focus: dom.focusOf(element, role),
        ...(popup && popup !== "false" ? { opens: popup === "true" ? "menu" : popup } : {}), ...(shortcuts.length ? { shortcuts } : {})
      };
    },
    unreadReason(element: Element): string | undefined {
      const listed = vocabulary.unread.find(([selector]) => element.matches(selector))?.[1];
      if (listed) return listed;
      // A closed shadow root looks like a defined custom element that shows something and holds nothing.
      const shows = !element.shadowRoot && !element.hasChildNodes() && customElements.get(element.localName) && element.getClientRects().length;
      return shows ? "it may hold a closed shadow root" : undefined;
    },
    modalityOf(element: Element): PageObject["modal"] {
      if (element.matches(":modal")) return "top-layer";
      return element.getAttribute("aria-modal") === "true" ? "declared" : undefined;
    },
    isCurrent(element: Element, role: string): boolean {
      if (role === "radio") return element.getAttribute("aria-checked") === "true" || (element as HTMLInputElement).checked === true;
      return element.getAttribute("aria-selected") === "true" || !["false", null].includes(element.getAttribute("aria-current"));
    },
    radiosOf(element: Element): RecognizedObject | undefined {
      if (!element.matches('input[type="radio"][name]')) return undefined;
      const group = element.closest('fieldset,[role="group"],form') ?? document.body;
      return { key: `${dom.keyOf(group)}/${(element as HTMLInputElement).name}`, role: "radiogroup", name: dom.nameOf(group, "group"), focus: "none" };
    },
    /** A container of controls, and what kind of one. */
    holds(element: Element, role: string): Pick<PageObject, "widget" | "modal" | "unread"> {
      const modal = dom.modalityOf(element), unread = dom.unreadReason(element);
      return { widget: vocabulary.widgets.includes(role) && element.hasAttribute("role"), ...(modal ? { modal } : {}), ...(unread ? { unread } : {}) };
    },
    isControl(element: Element, role: string): boolean {
      return !element.matches(":disabled") && (vocabulary.controls.includes(role) || dom.focusOf(element, role) === "stop");
    },
    /** A control, or what holds one, or a target. Anything else has no part in how a user moves. */
    objectFor(element: Element, within: readonly string[]): PageObject | undefined {
      const role = dom.roleOf(element);
      const held = dom.holds(element, role), radios = dom.radiosOf(element);
      const takesPart = held.widget || held.modal || held.unread || dom.isControl(element, role);
      if (!targets.includes(element) && (!takesPart || !dom.isVisible(element))) return undefined;
      return {
        ...dom.describe(element), ...held, within, id: element.id, autofocus: element.hasAttribute("autofocus"), current: dom.isCurrent(element, role),
        controls: [...dom.ids(element, "aria-controls"), ...dom.ids(element, "aria-owns")], ...(radios ? { radios } : {})
      };
    },
    visit(element: Element, within: readonly string[]): void {
      if (dom.isLeftOut(element)) return;
      const object = dom.objectFor(element, within);
      if (object) objects.push(object);
      if (element.matches("select")) return;
      const holds = object && (object.modal || object.unread || object.widget);
      const around = holds ? [object.key, ...within] : within;
      for (const node of dom.nodesIn(element)) if (node instanceof Element) dom.visit(node, around);
    }
  };
  dom.visit(document.documentElement, []);
  return { document: `${performance.timeOrigin}`, objects, targets: targets.map((target) => dom.keyOf(target as Element)), ...(position ? { position: dom.describe(position) } : {}) };
};

/** The controls that opened a container, by its key. */
export type OpenersOf = (container: string) => readonly RecognizedObject[];
export type RecognizedPage = Readonly<{
  structure: RecognizedStructure;
  /** What the target locator matched. */
  targets: readonly RecognizedObject[];
  /** The object the user is at. An observation, so it is not part of the structure. */
  position?: RecognizedObject;
}>;

/** Recognizes one page throughout a session, so that an object has the same key every time. */
export class PlaywrightRecognition {
  private readonly focus: PlaywrightFocus;
  private registry?: JSHandle<Registry>;

  constructor(private readonly page: Page) { this.focus = new PlaywrightFocus(page); }

  async recognize(target: Locator, openersOf: OpenersOf): Promise<RecognizedPage> {
    const reading = await this.withElements(target, (registry, targets) =>
      this.focus.withFocusedHandle("object", (position) => this.page.evaluate(readPage, { registry, targets, position, vocabulary })));
    return {
      structure: structureOf(reading, openersOf),
      // An element that a page leaves out of what a user can reach is not an object of it.
      targets: reading.targets.flatMap((key) => { const found = reading.objects.find((object) => object.key === key); return found ? [objectOf(found)] : []; }),
      ...(reading.position ? { position: reading.position } : {})
    };
  }

  /** The key of each object a locator matches; undefined for one that was never recognized. */
  async keysOf(locator: Locator): Promise<readonly (string | undefined)[]> {
    return this.withElements(locator, (registry, elements) =>
      this.page.evaluate(({ registry, elements }) => elements.map((element) => registry.keys.get(element as Element)), { registry, elements }));
  }

  /** The key of the object the user is at (`object`), or of the element that typed text goes to (`dom`). */
  async focusedKey(focus: "object" | "dom"): Promise<string | undefined> {
    const registry = await this.currentRegistry();
    return this.focus.withFocusedHandle(focus, (element) =>
      this.page.evaluate(({ registry, element }) => element ? registry.keys.get(element) : undefined, { registry, element }));
  }

  private async withElements<T>(locator: Locator, work: (registry: JSHandle<Registry>, elements: ElementHandle[]) => Promise<T>): Promise<T> {
    const registry = await this.currentRegistry();
    return withElementHandles(locator, (elements) => work(registry, elements));
  }

  /** A loaded document takes the registry of the one before it along, so keys never outlive their document. */
  private async currentRegistry(): Promise<JSHandle<Registry>> {
    const alive = await this.registry?.evaluate(() => true).catch(() => false);
    if (!this.registry || !alive) this.registry = await this.page.evaluateHandle(() => ({ keys: new WeakMap<Element, string>(), next: 0 }));
    return this.registry;
  }
}

const objectOf = ({ key, role, name, focus, opens, shortcuts }: RecognizedObject): RecognizedObject => ({ key, role, name, focus, ...(opens ? { opens } : {}), ...(shortcuts ? { shortcuts } : {}) });

/** The surfaces and stops that the objects of a page form. */
export function structureOf({ document, objects }: Pick<PageReading, "document" | "objects">, openersOf: OpenersOf): RecognizedStructure {
  // The top layer is above every modal that only declares itself one.
  const modals = (["declared", "top-layer"] as const).flatMap((kind) => objects.filter(({ modal }) => modal === kind));
  const surfaceOf = ({ within }: PageObject) => within.find((key) => modals.some((modal) => modal.key === key)) ?? document;
  const surface = (container: RecognizedObject): RecognizedSurface => {
    const members = objects.filter((object) => !object.modal && surfaceOf(object) === container.key);
    const autofocus = members.find((object) => object.autofocus)?.key;
    return { container, ...(autofocus ? { autofocus } : {}), stops: stopsOf(members, openersOf), openers: openersOf(container.key) };
  };
  return { surfaces: [surface({ key: document, role: "document", name: "", focus: "none" }), ...modals.map((modal) => surface(objectOf(modal)))] };
}

function stopsOf(members: readonly PageObject[], openersOf: OpenersOf): readonly RecognizedStop[] {
  const unread = new Set(members.filter((object) => object.unread).map(({ key }) => key));
  const widgets = new Map(members.filter((object) => object.widget).map((object) => [object.key, object]));
  /** The widget that an object is an item of: the closest one around it that holds its role. */
  const holderOf = ({ role, within }: PageObject) => within.find((key) => compositeContainers[role]?.includes(widgets.get(key)?.role ?? ""));
  const widget = (container: RecognizedObject, items: readonly PageObject[], around: Partial<Pick<RecognizedWidget, "owner" | "parent">>): RecognizedWidget => {
    const current = items.find((item) => item.current)?.key;
    return { kind: "widget", container, items: items.map(objectOf), ...(current ? { current } : {}), ...around, openers: openersOf(container.key) };
  };
  const stopOf = (object: PageObject): RecognizedStop | undefined => {
    if (object.within.some((key) => unread.has(key)) || holderOf(object)) return undefined;
    if (object.unread) return { kind: "opaque", container: objectOf(object), contents: members.filter(({ within }) => within.includes(object.key)).map(objectOf), reason: object.unread };
    if (object.widget) {
      const owner = members.find(({ role, controls }) => role === "combobox" && controls.includes(object.id))?.key;
      const parent = object.within.find((key) => widgets.has(key));
      return widget(objectOf(object), members.filter((item) => holderOf(item) === object.key), { ...(owner ? { owner } : {}), ...(parent ? { parent } : {}) });
    }
    if (!object.radios) return { kind: "object", object: objectOf(object) };
    const group = members.filter(({ radios }) => radios?.key === object.radios!.key);
    return group[0] === object ? widget(object.radios, group, {}) : undefined;
  };
  return members.map(stopOf).filter((stop) => stop !== undefined);
}
