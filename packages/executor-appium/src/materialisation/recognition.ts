// Pure native accessibility-tree recognition over Appium XML, delegating all matching to nativeQueryCompiler.
import { DOMParser, type Document as XmlDocument, type Element as XmlElement } from "@xmldom/xmldom";
import xpath from "xpath";
import type { DerivedLocator } from "@journey-mesh/plugin";
import type { ResolvedAccessibleLocator, ResolvedObservationBinding } from "@journey-mesh/runner";
import { nativeQueryCompiler, type NativeQueryVocabulary } from "../query-compiler.js";

export type NativePlatformId = "android" | "ios";

/** One node in a native Android (UiAutomator2) or iOS (XCUITest) accessibility hierarchy snapshot. */
export type RecognizedNativeNode = Readonly<{
  key: string;
  tag: string;
  nativeType: string;
  roles: readonly string[];
  name?: string;
  visible: boolean;
  enabled: boolean;
  focused: boolean;
  interactable: boolean;
  attributes: Readonly<Record<string, string>>;
  parentKey?: string;
  childKeys: readonly string[];
}>;

export type RecognizedNativeScreen = Readonly<{
  platform: NativePlatformId;
  nodes: readonly RecognizedNativeNode[];
  byKey: ReadonlyMap<string, RecognizedNativeNode>;
}>;

type ParsedScreen = Readonly<{ document: XmlDocument; elements: WeakMap<XmlElement, RecognizedNativeNode> }>;
const parsedScreens = new WeakMap<RecognizedNativeScreen, ParsedScreen>();

const sensitiveAttributes = (platform: NativePlatformId, nativeType: string, attributes: Record<string, string>): readonly string[] =>
  platform === "android" && attributes.password === "true" ? ["text", "content-desc"]
    : platform === "ios" && nativeType === "XCUIElementTypeSecureTextField" ? ["value", "label"] : [];

function readAttributes(element: XmlElement, vocabulary: NativeQueryVocabulary, platform: NativePlatformId) {
  const attributes: Record<string, string> = {};
  for (let i = 0; i < element.attributes.length; i++) {
    const attr = element.attributes.item(i)!;
    attributes[attr.name] = attr.value;
  }
  const nativeType = attributes[vocabulary.roleAttribute] ?? "";
  // WebDriverAgent never reports `selected`; it lists the state among an element's `traits`, e.g. "Button, Selected".
  if (platform === "ios" && !Object.hasOwn(attributes, "selected") && Object.hasOwn(attributes, "traits")) {
    attributes.selected = String(attributes.traits.split(/\s*,\s*/).includes("Selected"));
    element.setAttribute("selected", attributes.selected);
  }
  for (const attr of sensitiveAttributes(platform, nativeType || element.tagName, attributes)) {
    if (Object.hasOwn(attributes, attr)) { attributes[attr] = ""; element.setAttribute(attr, ""); }
  }
  return { attributes, nativeType };
}

/** Parse an Appium XML page source into an immutable, XPath-queryable native accessibility tree. */
export function parseNativeScreen(xml: string, vocabulary: NativeQueryVocabulary, platform: NativePlatformId): RecognizedNativeScreen {
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error("Native accessibility XML must not declare DOCTYPE or ENTITY");
  const document = new DOMParser({
    onError(level, message) { if (level === "fatalError" || level === "error") throw new Error(`Invalid native accessibility XML: ${message}`); }
  }).parseFromString(xml, "text/xml");
  const roleEntries = Object.entries(vocabulary.roles);
  const nodes: RecognizedNativeNode[] = [];
  const elements = new WeakMap<XmlElement, RecognizedNativeNode>();
  let sequence = 0;

  const visit = (element: XmlElement, parentKey?: string): string => {
    const { attributes, nativeType } = readAttributes(element, vocabulary, platform);
    const key = `n${sequence++}`;
    const name = vocabulary.nameAttributes.map((attr) => attributes[attr]).find(Boolean);
    const slot = nodes.length;
    nodes.push(undefined as unknown as RecognizedNativeNode);
    const childKeys: string[] = [];
    for (let child = element.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1) childKeys.push(visit(child as XmlElement, key));
    }
    const node: RecognizedNativeNode = Object.freeze({
      key, tag: element.tagName, nativeType: nativeType || element.tagName,
      roles: Object.freeze(roleEntries.flatMap(([role, types]) => types.includes(nativeType) ? [role] : [])),
      ...(name ? { name } : {}),
      visible: attributes[vocabulary.visibleAttribute] === "true",
      enabled: attributes.enabled !== "false",
      focused: attributes.focused === "true",
      interactable: platform === "android" ? attributes.clickable === "true" : attributes.hittable === "true",
      attributes: Object.freeze(attributes),
      ...(parentKey ? { parentKey } : {}),
      childKeys: Object.freeze(childKeys)
    });
    nodes[slot] = node;
    elements.set(element, node);
    return key;
  };

  if (document.documentElement) visit(document.documentElement);
  const frozen = Object.freeze(nodes);
  const screen: RecognizedNativeScreen = Object.freeze({ platform, nodes: frozen, byKey: new Map(frozen.map((node) => [node.key, node])) });
  parsedScreens.set(screen, { document, elements });
  return screen;
}

function selectNodes(screen: RecognizedNativeScreen, query: string): readonly RecognizedNativeNode[] {
  const parsed = parsedScreens.get(screen);
  if (!parsed) throw new Error("Native screen was not created by parseNativeScreen");
  const selected = xpath.select(query, parsed.document as unknown as Node);
  if (!Array.isArray(selected)) return [];
  const matched = new Set(selected.flatMap((item) => {
    const node = parsed.elements.get(item as unknown as XmlElement);
    return node ? [node.key] : [];
  }));
  return screen.nodes.filter((node) => matched.has(node.key));
}

/** Match a UJG AccessibleLocator against a parsed native screen using the compiled execution XPath. */
export const matchNativeLocator = (
  screen: RecognizedNativeScreen, vocabulary: NativeQueryVocabulary, locator: ResolvedAccessibleLocator, options?: Readonly<{ requireVisible?: boolean }>
): readonly RecognizedNativeNode[] => selectNodes(screen, nativeQueryCompiler(vocabulary).locatorQuery(locator, options));

/** Match a UJG ObservationBinding list (conjunction within each binding, union across bindings). */
export const matchNativeObservation = (
  screen: RecognizedNativeScreen, vocabulary: NativeQueryVocabulary, bindings: readonly ResolvedObservationBinding[]
): readonly RecognizedNativeNode[] => selectNodes(screen, nativeQueryCompiler(vocabulary).observationQuery(bindings));

const preferredRole = (node: RecognizedNativeNode): string | undefined =>
  node.roles.find((role) => !role.includes(".") && !role.startsWith("XCUIElementType")) ?? node.roles[0];

function locatorCandidates(
  screen: RecognizedNativeScreen, vocabulary: NativeQueryVocabulary, node: RecognizedNativeNode, role: string
): readonly Extract<DerivedLocator, { role: string }>[] {
  const idKey = screen.platform === "android" ? "resource-id" : "name";
  const idVal = node.attributes[idKey];
  const idFeatures: Record<string, string> = idVal ? { [idKey]: idVal } : {};
  const allFeatures = Object.fromEntries(vocabulary.features.flatMap((name) => {
    const value = node.attributes[name];
    return value && name !== vocabulary.roleAttribute && name !== vocabulary.visibleAttribute ? [[name, value]] : [];
  }));
  return [
    ...(idVal ? [{ role, features: idFeatures }] : []),
    ...(node.name ? [{ role, accessibleName: node.name, features: {} }] : []),
    ...(node.name && idVal ? [{ role, accessibleName: node.name, features: idFeatures }] : []),
    ...(Object.keys(allFeatures).length ? [{ role, ...(node.name ? { accessibleName: node.name } : {}), features: allFeatures }] : [])
  ];
}

/** Synthesize a unique DerivedLocator for `node` if the platform vocabulary can address it unambiguously. */
export function synthesizeNativeLocator(
  screen: RecognizedNativeScreen, vocabulary: NativeQueryVocabulary, node: RecognizedNativeNode, options?: Readonly<{ requireVisible?: boolean }>
): DerivedLocator | undefined {
  const role = preferredRole(node);
  if (!role) return undefined;
  return locatorCandidates(screen, vocabulary, node, role).find((candidate) => {
    const locator: ResolvedAccessibleLocator = {
      id: "synthesized", role: candidate.role, ...(candidate.accessibleName !== undefined ? { accessibleName: candidate.accessibleName } : {}),
      features: Object.entries(candidate.features).map(([name, value]) => ({ id: `${name}=${value}`, name, value })), contexts: []
    };
    const found = matchNativeLocator(screen, vocabulary, locator, options);
    return found.length === 1 && found[0]!.key === node.key;
  });
}

export function describeNativeNode(node: RecognizedNativeNode): string {
  const role = preferredRole(node) ?? node.nativeType;
  const id = node.attributes["resource-id"] ?? node.attributes.name;
  return node.name ? `${role} "${node.name}"` : id ? `${role} (${id})` : role;
}
