import type { performedModalities } from "../materialization.js";

/**
 * What an interaction policy reasons about, and what it answers. Recognition describes one page as pure
 * data; the policy says how a user is meant to take a movement there. A policy never sees the page, whether
 * a key works, or where focus actually is, so nothing the product does wrong becomes its intent.
 */

/** An object on the page that a user can be at or act on. */
export type RecognizedObject = Readonly<{
  /** Identifies the object in every structure recognized during one session. */
  key: string;
  role: string;
  name: string;
  /**
   * `stop`: in the sequential focus order. `programmatic`: an explicit `tabindex="-1"`.
   * `missing`: a control that the product left unfocusable. `none`: not a control.
   */
  focus: "stop" | "programmatic" | "missing" | "none";
  /** The role of the popup the object says it opens. */
  opens?: string;
  /** The shortcuts the object says it is taken with, as the page lists them. Whether one is meant to be used is for the policy to say. */
  shortcuts?: readonly string[];
}>;

/** A composite widget of a known pattern. Its items are in document order. */
export type RecognizedWidget = Readonly<{
  kind: "widget";
  container: RecognizedObject;
  items: readonly RecognizedObject[];
  /** The key of the selected, checked or current item. */
  current?: string;
  /** The key of the combobox that keeps focus while its keys move in this widget. */
  owner?: string;
  /** The key of the widget this one is nested in, such as the menu around a submenu. */
  parent?: string;
  openers: readonly RecognizedObject[];
}>;

/** One place in the document order of a surface. */
export type RecognizedStop =
  | Readonly<{ kind: "object"; object: RecognizedObject }>
  | RecognizedWidget
  /** Something whose focus order cannot be read: a frame, a closed shadow root, or an unknown widget pattern. */
  | Readonly<{ kind: "opaque"; container: RecognizedObject; contents: readonly RecognizedObject[]; reason: string }>;

/** The document, or a modal above it. */
export type RecognizedSurface = Readonly<{
  /** The modal itself; for the document, an object whose key changes when a new document is loaded. */
  container: RecognizedObject;
  /** The key of the object the product marks with `autofocus`. */
  autofocus?: string;
  stops: readonly RecognizedStop[];
  /** The controls that opened it, the most direct one first. Empty when no movement of this session did. */
  openers: readonly RecognizedObject[];
}>;

/** The document first and the topmost modal, where the user is, last. */
export type RecognizedStructure = Readonly<{ surfaces: readonly [RecognizedSurface, ...RecognizedSurface[]] }>;

/** The policy cannot say what is intended, and why. */
export type Unknown = Readonly<{ unknown: string }>;

/** Where the user is if the interactions so far went as intended. Never where focus was observed. */
export type ExpectedStart =
  | Readonly<{ at: "document" }>
  | Readonly<{ at: "object"; object: RecognizedObject }>;

export type MaterialisedModality = (typeof performedModalities)[number];

/** One movement to derive steps for, in the structure recognized before any input is sent. */
export type RecognizedMovement = Readonly<{
  modality: MaterialisedModality;
  target: RecognizedObject;
  /** Whether a Command is invoked at the target. A movement that crosses to an adjacent State invokes none. */
  command: boolean;
  start: ExpectedStart | Unknown;
  structure: RecognizedStructure;
}>;

export type IntendedStep =
  | Readonly<{ kind: "move"; moveKindId: string; to?: RecognizedObject }>
  | Readonly<{ kind: "activation"; on?: RecognizedObject }>
  /** The shortcut that the object exposes, performed without reaching the object. `keys` is the one of those it exposes that is meant. */
  | Readonly<{ kind: "shortcut"; on: RecognizedObject; keys: string }>;

/** The intended steps. Empty only for text entry into the field the user is expected to be at. */
export type CanonicalIntent = Readonly<{ steps: readonly IntendedStep[] }>;

/** Where the intended way of going on ends: a loaded entry, or the object a movement acts on. A shortcut acts on it without the user going there. */
export type CanonicalEnd =
  | Readonly<{ kind: "entry" }>
  | Readonly<{ kind: "movement"; target: RecognizedObject; before: RecognizedStructure; shortcut?: true }>;

export type InteractionPolicy<O = unknown> = Readonly<{
  name: string;
  /** Changes whenever the same structure and options can give different steps. */
  version: string;
  /** Applies the defaults and rejects unknown or invalid options. The result is plain JSON data. */
  parse(options: Record<string, unknown>): O;
  /** The steps a user is meant to take, whether or not they work. */
  canonical(movement: RecognizedMovement, options: O): CanonicalIntent | Unknown;
  /** Where the user is meant to be after `end`, in the structure recognized since. */
  startAfter(end: CanonicalEnd, structure: RecognizedStructure, options: O): ExpectedStart | Unknown;
  /** Options that applied to nothing in the structures of a session. Reported, because tests share options. */
  unusedOptions?(options: O, structures: readonly RecognizedStructure[]): readonly string[];
}>;
