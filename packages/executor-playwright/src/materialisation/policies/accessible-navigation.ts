import {
  keyboardInputModalityId, nextItemMoveKindId, nextStopMoveKindId, pointAtMoveKindId, pointerInputModalityId, previousItemMoveKindId, previousStopMoveKindId
} from "@journey-mesh/execution-model";
import { knownOptions, optionsObject, requiredString } from "@journey-mesh/plugin";
import { compositeWidgetRoles } from "../../widgets.js";
import type {
  CanonicalEnd, CanonicalIntent, ExpectedStart, InteractionPolicy, RecognizedMovement, RecognizedObject, RecognizedStop, RecognizedStructure, RecognizedSurface,
  RecognizedWidget, Unknown
} from "../policy.js";
import { activeSurface, containersAround, describeObject, endOf, findObject, objectsOf, openContainers, stepsTo, widgetsOf } from "../structure.js";

/**
 * Keyboard navigation as the HTML focus order and the WAI-ARIA Authoring Practices describe it: stops follow
 * document order inside the open modal, and a composite widget is one stop, entered at its current item.
 */

type ObjectRef = Readonly<{ role: string; name: string }>;

/** What the author says about one container, named by its role and accessible name; `""` names one without a name. */
export type ContainerOverride = Readonly<{
  container: ObjectRef;
  /** `items`: one stop, with item moves inside. `stops`: every item is a stop of its own. */
  movement?: "items" | "stops";
  /** Where the user is when the container opens: an object in it, or the container itself. */
  initialFocus?: ObjectRef;
}>;

export type AccessibleNavigationOptions = Readonly<{
  overrides: readonly ContainerOverride[];
  /**
   * The objects whose Commands a keyboard user is meant to invoke by the shortcut that the object exposes, and not by
   * moving to it: an object that exposes a shortcut is not thereby meant to be taken by it, and one named here that
   * exposes none leaves the intent unknown.
   */
  shortcuts: readonly ObjectRef[];
}>;
const optionNames = Object.keys({ overrides: true, shortcuts: true } satisfies Record<keyof AccessibleNavigationOptions, true>);

const unknown = (reason: string): Unknown => ({ unknown: reason });

export const accessibleNavigation: InteractionPolicy<AccessibleNavigationOptions> = {
  name: "accessible-navigation",
  version: "2",
  parse(options) {
    knownOptions(options, optionNames);
    const overrides = parseList(options.overrides, "overrides").map((entry, index) => parseOverride(entry, `overrides[${index}]`));
    const repeated = overrides.find(({ container }, index) => overrides.findIndex((other) => isNamed(container)(other.container)) !== index);
    if (repeated) throw new Error(`overrides name ${describeObject(repeated.container)} more than once`);
    const shortcuts = parseList(options.shortcuts, "shortcuts").map((entry, index) => parseRef(entry, `shortcuts[${index}]`));
    const twice = shortcuts.find((ref, index) => shortcuts.findIndex(isNamed(ref)) !== index);
    if (twice) throw new Error(`shortcuts name ${describeObject(twice)} more than once`);
    return { overrides, shortcuts };
  },

  canonical(movement, options) {
    const { target, structure, modality } = movement;
    const surface = activeSurface(structure);
    if (!findObject(surface, target.key)) return unknown(`${describeObject(target)} is not on ${describeSurface(surface)}, where the user is`);
    if (modality === keyboardInputModalityId && movement.command && options.shortcuts.some(isNamed(target))) return shortcutOf(target);
    const moves = modality === pointerInputModalityId ? { kinds: [pointAtMoveKindId] } : focusMoves(movement, surface, options);
    return "unknown" in moves ? moves : { steps: stepsTo(target, moves.kinds, endOf(movement)) };
  },

  startAfter(end, structure, options) {
    const surface = activeSurface(structure);
    const before = end.kind === "entry" ? undefined : openContainers(end.before);
    if (end.kind === "entry" || !before?.has(surface.container.key)) return initialFocus(surface, options);
    const popup = widgetsOf(surface).find((widget) => !before.has(widget.container.key) && isPopupOf(widget, end.target));
    if (popup) return initialFocus(popup, options);
    const acted = findObject(surface, end.target.key);
    if (acted && end.shortcut) return unknown(`${describeObject(acted)} was taken by its shortcut, which leaves the user where they were, and that is not known after it`);
    return acted ? { at: "object", object: acted } : opener(end, structure);
  },

  unusedOptions({ overrides, shortcuts }, structures) {
    const surfaces = structures.flatMap((structure) => structure.surfaces);
    const containers = surfaces.flatMap((surface) => [surface, ...widgetsOf(surface)]).map(({ container }) => container);
    const objects = surfaces.flatMap(({ stops }) => stops.flatMap(objectsOf));
    return [
      ...overrides.filter(({ container }) => !containers.some(isNamed(container))).map(({ container }) => `No ${describeObject(container)} was recognized, so its override applied to nothing`),
      ...shortcuts.filter((ref) => !objects.some(isNamed(ref))).map((ref) => `No ${describeObject(ref)} was recognized, so its shortcut applied to nothing`)
    ];
  }
};

const parseList = (value: unknown, label: string): readonly unknown[] => {
  if (value !== undefined && !Array.isArray(value)) throw new Error(`${label} must be a list`);
  return value ?? [];
};

function parseOverride(value: unknown, label: string): ContainerOverride {
  const entry = optionsObject(value, label);
  knownOptions(entry, ["container", "movement", "initialFocus"]);
  const container = parseRef(entry.container, `${label}.container`);
  const { movement } = entry;
  if (movement === undefined && entry.initialFocus === undefined) throw new Error(`${label} must set movement or initialFocus`);
  if (movement !== undefined && movement !== "items" && movement !== "stops") throw new Error(`${label}.movement must be items or stops`);
  if (movement !== undefined && !compositeWidgetRoles.has(container.role)) {
    throw new Error(`${label}.movement applies to a widget (${[...compositeWidgetRoles].join(", ")}), not to a ${container.role}`);
  }
  return { container, ...(movement ? { movement } : {}), ...(entry.initialFocus === undefined ? {} : { initialFocus: parseRef(entry.initialFocus, `${label}.initialFocus`) }) };
}

function parseRef(value: unknown, label: string): ObjectRef {
  const ref = optionsObject(value, label);
  knownOptions(ref, ["role", "name"]);
  if (typeof ref.name !== "string") throw new Error(`${label}.name must be the accessible name, or "" for an object without one`);
  return { role: requiredString(ref.role, `${label}.role`), name: ref.name };
}

const isNamed = (ref: ObjectRef) => ({ role, name }: ObjectRef): boolean => role === ref.role && name === ref.name;
const overrideOf = (container: RecognizedObject, { overrides }: AccessibleNavigationOptions) => overrides.find((override) => isNamed(override.container)(container));
const describeSurface = ({ container }: RecognizedSurface): string => container.role === "document" ? "the document" : `the open ${describeObject(container)}`;
const entryItem = ({ items, current }: RecognizedWidget): RecognizedObject | undefined => items.find(({ key }) => key === current) ?? items[0];

/** The shortcut that the object exposes, performed where the user is: of several, the first that it lists. */
function shortcutOf(target: RecognizedObject): CanonicalIntent | Unknown {
  const [keys] = target.shortcuts ?? [];
  if (keys === undefined) return unknown(`${describeObject(target)} is configured to be taken by its shortcut, and it exposes none`);
  return { steps: [{ kind: "shortcut", on: target, keys }] };
}

type Moves = Readonly<{ kinds: readonly string[] }>;
const repeat = (kind: string, count: number): string[] => Array.from({ length: count }, () => kind);

/** The moves from the expected start to the target, counted in the intended order. */
function focusMoves({ target, start }: RecognizedMovement, surface: RecognizedSurface, options: AccessibleNavigationOptions): Moves | Unknown {
  if ("unknown" in start) return start;
  const order = focusOrder(surface, options);
  const from = start.at === "document" || start.object.key === surface.container.key ? -1 : positionOf(order, start.object);
  const to = positionOf(order, target);
  const arrival = order[to]!;
  if (arrival.kind === "opaque") return unknown(`${describeObject(target)} is in ${describeObject(arrival.container)}: ${arrival.reason}`);
  if (arrival.kind === "object") return stopMoves(order, from, to, target);
  return widgetMoves({ order, from, to, target, widget: arrival, ...(start.at === "object" ? { origin: start.object } : {}) });
}

/** The stops in document order. A widget whose items are stops is spelled out. */
function focusOrder(surface: RecognizedSurface, options: AccessibleNavigationOptions): readonly RecognizedStop[] {
  return surface.stops.flatMap((stop): readonly RecognizedStop[] => stop.kind === "widget" && overrideOf(stop.container, options)?.movement === "stops"
    ? stop.items.map((object) => ({ kind: "object", object: { ...object, focus: "stop" } }))
    : [stop]);
}

const positionOf = (order: readonly RecognizedStop[], { key }: RecognizedObject): number => order.findIndex((stop) => objectsOf(stop).some((object) => object.key === key));

/** A widget that follows a combobox or another widget, so stop moves neither enter nor leave it. */
const isAttached = (stop: RecognizedStop): stop is RecognizedWidget => stop.kind === "widget" && Boolean(stop.owner ?? stop.parent);

/** Whether a stop move on its way to another object lands here. */
const isLanding = (stop: RecognizedStop): boolean => stop.kind === "opaque" || (!isAttached(stop) && objectsOf(stop).some(({ focus }) => focus === "stop"));

function stopMoves(order: readonly RecognizedStop[], from: number, to: number, target: RecognizedObject): Moves | Unknown {
  if (from === to) return { kinds: [] };
  const arrival = order[to]!;
  if (arrival.kind === "object" && arrival.object.focus === "programmatic") return unknown(`${describeObject(target)} is taken out of the focus order with tabindex="-1"`);
  if (arrival.kind === "object" && arrival.object.focus === "none") return unknown(`${describeObject(target)} is not a control, so it has no place in the focus order`);
  const forward = from < to;
  const crossed = (forward ? order.slice(from + 1, to) : order.slice(to + 1, from)).filter(isLanding);
  const departure = order.slice(from, from + 1);
  if (departure.some(isAttached)) return unknown(`the expected start is in a widget that stop moves do not leave, so the way to ${describeObject(target)} is not known`);
  const unread = [...departure, ...crossed].find((stop) => stop.kind === "opaque");
  if (unread) return unknown(`${describeObject(unread.container)} is on the way to ${describeObject(target)}: ${unread.reason}`);
  return { kinds: repeat(forward ? nextStopMoveKindId : previousStopMoveKindId, crossed.length + 1) };
}

type WidgetMovement = Readonly<{
  order: readonly RecognizedStop[];
  from: number;
  to: number;
  target: RecognizedObject;
  widget: RecognizedWidget;
  /** The object the user starts at, when that is not the document. */
  origin?: RecognizedObject;
}>;

/** Into the widget at its entry item, or on from the item the user is at, then item by item. */
function widgetMoves({ order, from, to, target, widget, origin }: WidgetMovement): Moves | Unknown {
  if (from === to && origin) return itemMoves(widget, origin, target);
  if (widget.parent) return unknown(`${describeObject(target)} is in the submenu ${describeObject(widget.container)}, and the expected start is outside it`);
  const owner = order.findIndex((stop) => stop.kind === "object" && stop.object.key === widget.owner);
  if (widget.owner && owner < 0) return unknown(`the control that moves in ${describeObject(widget.container)} is not on the same surface`);
  const approach = widget.owner ? stopMoves(order, from, owner, target) : stopMoves(order, from, to, target);
  if ("unknown" in approach) return approach;
  const inside = itemMoves(widget, entryItem(widget) ?? widget.container, target);
  if ("unknown" in inside) return inside;
  return { kinds: [...approach.kinds, ...(widget.owner ? [nextItemMoveKindId] : []), ...inside.kinds] };
}

function itemMoves({ items, container }: RecognizedWidget, from: RecognizedObject, target: RecognizedObject): Moves | Unknown {
  const start = items.findIndex(({ key }) => key === from.key);
  const end = items.findIndex(({ key }) => key === target.key);
  if (start < 0 || end < 0) return unknown(`${describeObject(container)} is a whole widget, so the item to move ${start < 0 ? "from" : "to"} is not known`);
  return { kinds: repeat(start < end ? nextItemMoveKindId : previousItemMoveKindId, Math.abs(end - start)) };
}

/** A menu is always a popup; any other widget is one only when the control the movement acts on says so. */
function isPopupOf({ container, owner }: RecognizedWidget, { opens }: RecognizedObject): boolean {
  return !owner && (container.role === "menu" || container.role === opens);
}

function initialFocus(opened: RecognizedSurface | RecognizedWidget, options: AccessibleNavigationOptions): ExpectedStart | Unknown {
  const configured = overrideOf(opened.container, options)?.initialFocus;
  if (configured) return configuredFocus(opened, configured);
  if (!("stops" in opened)) return landingOn(opened);
  const autofocus = opened.autofocus ? findObject(opened, opened.autofocus) : undefined;
  if (autofocus) return { at: "object", object: autofocus };
  if (opened.container.role === "document") return { at: "document" };
  const first = focusOrder(opened, options).find(isLanding);
  return first ? landingOn(first) : { at: "object", object: opened.container };
}

function configuredFocus(opened: RecognizedSurface | RecognizedWidget, ref: ObjectRef): ExpectedStart | Unknown {
  const inside = "stops" in opened ? opened.stops.flatMap(objectsOf) : opened.items;
  const [object, ...others] = [opened.container, ...inside].filter(isNamed(ref));
  if (object && !others.length) return { at: "object", object };
  return unknown(`initialFocus of ${describeObject(opened.container)} names ${describeObject(ref)}, which matches ${others.length ? `${others.length + 1} objects` : "no object"} there`);
}

/** Where the user is once a stop move has landed on a stop. */
function landingOn(stop: RecognizedStop): ExpectedStart | Unknown {
  if (stop.kind === "opaque") return unknown(`${describeObject(stop.container)} comes first: ${stop.reason}`);
  return { at: "object", object: stop.kind === "object" ? stop.object : entryItem(stop) ?? stop.container };
}

/** The object is gone. When what contained it closed, the user is back at the nearest opener that is still there. */
function opener({ target, before }: Extract<CanonicalEnd, { kind: "movement" }>, structure: RecognizedStructure): ExpectedStart | Unknown {
  const open = openContainers(structure);
  const closed = containersAround(before, target.key).filter(({ container }) => !open.has(container.key));
  const surface = activeSurface(structure);
  const found = closed.flatMap(({ openers }) => openers).map(({ key }) => findObject(surface, key)).find((object) => object !== undefined);
  if (found) return { at: "object", object: found };
  const cause = closed.length ? `${describeObject(closed[0]!.container)} closed, and what opened it is not there any more` : `${describeObject(target)} is not there any more`;
  return unknown(cause);
}
