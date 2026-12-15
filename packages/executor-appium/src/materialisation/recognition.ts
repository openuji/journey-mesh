// Pure native accessibility-tree recognition over Appium page source XML.
// Drives matching and locator synthesis from the platform's NativeQueryVocabulary so one vocabulary governs both
// recognition and XPath compilation.
import type { DerivedLocator } from "@journey-mesh/plugin";
import type { ResolvedAccessibleLocator, ResolvedObservationBinding } from "@journey-mesh/runner";
import type { NativeQueryVocabulary } from "../query-compiler.js";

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

/** Target selector used by native interaction policies (e.g. pull-to-refresh on a scrollable list). */
export type NativeTargetSpec = Readonly<{
  role?: string;
  accessibleName?: string;
  features?: Readonly<Record<string, string>>;
}>;

const xmlEntities: Readonly<Record<string, string>> = {
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'"
};

function decodeXml(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith("#x")) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith("#")) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    return xmlEntities[entity] ?? match;
  });
}

function parseAttributes(raw: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of raw.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    attributes[match[1]!] = decodeXml(match[2] ?? match[3] ?? "");
  }
  return attributes;
}

function redactSensitive(platform: NativePlatformId, nativeType: string, attributes: Record<string, string>): void {
  if (platform === "android" && attributes.password === "true") {
    if ("text" in attributes) attributes.text = "";
    if ("content-desc" in attributes) attributes["content-desc"] = "";
  }
  if (platform === "ios" && nativeType === "XCUIElementTypeSecureTextField") {
    if ("value" in attributes) attributes.value = "";
    if ("label" in attributes) attributes.label = "";
  }
}

function rolesByNativeType(vocabulary: NativeQueryVocabulary): ReadonlyMap<string, readonly string[]> {
  const index = new Map<string, string[]>();
  for (const [role, nativeTypes] of Object.entries(vocabulary.roles)) {
    for (const nativeType of nativeTypes) {
      const list = index.get(nativeType);
      if (list) list.push(role);
      else index.set(nativeType, [role]);
    }
  }
  return index;
}

/** Parse an Appium XML page source into an immutable, queryable native accessibility tree. */
export function parseNativeScreen(xml: string, vocabulary: NativeQueryVocabulary, platform: NativePlatformId): RecognizedNativeScreen {
  const clean = xml.replace(/<!--[\s\S]*?-->/g, "").replace(/<\?[\s\S]*?\?>/g, "");
  const roleIndex = rolesByNativeType(vocabulary);
  const stack: { key: string; children: string[] }[] = [];
  const rawNodes: { node: Omit<RecognizedNativeNode, "childKeys">; children: string[] }[] = [];
  let sequence = 0;

  for (const match of clean.matchAll(/<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[^>"']*(?:"[^"]*"|'[^']*'))*\s*\/?)>/g)) {
    const [, closing, tag, body] = match;
    if (closing) { stack.pop(); continue; }
    const selfClosing = body!.trimEnd().endsWith("/");
    const attributes = parseAttributes(selfClosing ? body!.slice(0, -1) : body!);
    const nativeType = attributes[vocabulary.roleAttribute] ?? tag!;
    redactSensitive(platform, nativeType, attributes);
    const parent = stack.at(-1);
    const key = `n${sequence++}`;
    const name = vocabulary.nameAttributes.map((attr) => attributes[attr]).find((value) => Boolean(value));
    const entry = {
      node: {
        key, tag: tag!, nativeType,
        roles: Object.freeze([...(roleIndex.get(nativeType) ?? [])]),
        ...(name ? { name } : {}),
        visible: attributes[vocabulary.visibleAttribute] === "true",
        enabled: attributes.enabled !== "false",
        interactable: platform === "android" ? attributes.clickable === "true" : attributes.hittable === "true",
        attributes: Object.freeze(attributes),
        ...(parent ? { parentKey: parent.key } : {})
      },
      children: [] as string[]
    };
    if (parent) parent.children.push(key);
    rawNodes.push(entry);
    if (!selfClosing) stack.push({ key, children: entry.children });
  }

  const nodes = Object.freeze(rawNodes.map(({ node, children }) => Object.freeze({ ...node, childKeys: Object.freeze(children) })));
  const byKey = new Map(nodes.map((node) => [node.key, node]));
  return Object.freeze({ platform, nodes, byKey });
}

function matchesCore(
  node: RecognizedNativeNode,
  vocabulary: NativeQueryVocabulary,
  locator: Pick<ResolvedAccessibleLocator, "role" | "accessibleName" | "accessibleDescription" | "features">
): boolean {
  if (locator.accessibleDescription !== undefined) {
    throw new Error(`${vocabulary.label} does not support accessibleDescription locators`);
  }
  if (locator.role !== undefined) {
    const nativeTypes = vocabulary.roles[locator.role];
    if (!nativeTypes) throw new Error(`Unsupported ${vocabulary.nativeLabel} locator role ${locator.role}`);
    if (!nativeTypes.includes(node.nativeType)) return false;
  }
  if (locator.accessibleName !== undefined && !vocabulary.nameAttributes.some((attr) => node.attributes[attr] === locator.accessibleName)) {
    return false;
  }
  for (const feature of locator.features) {
    if (feature.value === "*") continue;
    if (!vocabulary.features.includes(feature.name)) throw new Error(`Unsupported ${vocabulary.nativeLabel} locator feature ${feature.name}`);
    if (node.attributes[feature.name] !== feature.value) return false;
  }
  return true;
}

function hasMatchingAncestor(
  screen: RecognizedNativeScreen,
  vocabulary: NativeQueryVocabulary,
  node: RecognizedNativeNode,
  context: ResolvedAccessibleLocator
): boolean {
  for (let current = node.parentKey ? screen.byKey.get(node.parentKey) : undefined; current; current = current.parentKey ? screen.byKey.get(current.parentKey) : undefined) {
    if (matchesLocatorNode(screen, vocabulary, current, context, false)) return true;
  }
  return false;
}

function matchesLocatorNode(
  screen: RecognizedNativeScreen,
  vocabulary: NativeQueryVocabulary,
  node: RecognizedNativeNode,
  locator: ResolvedAccessibleLocator,
  requireVisible: boolean
): boolean {
  if (requireVisible && !node.visible) return false;
  if (!matchesCore(node, vocabulary, locator)) return false;
  return locator.contexts.every((context) => hasMatchingAncestor(screen, vocabulary, node, context));
}

/** Match a UJG AccessibleLocator against a parsed native screen using the platform's vocabulary semantics. */
export function matchNativeLocator(
  screen: RecognizedNativeScreen,
  vocabulary: NativeQueryVocabulary,
  locator: ResolvedAccessibleLocator,
  { requireVisible = true }: Readonly<{ requireVisible?: boolean }> = {}
): readonly RecognizedNativeNode[] {
  return screen.nodes.filter((node) => matchesLocatorNode(screen, vocabulary, node, locator, requireVisible));
}

/** Match a policy target specification against a parsed native screen. */
export function matchNativeTarget(
  screen: RecognizedNativeScreen,
  vocabulary: NativeQueryVocabulary,
  target: NativeTargetSpec,
  options?: Readonly<{ requireVisible?: boolean }>
): readonly RecognizedNativeNode[] {
  const features = Object.entries(target.features ?? {}).map(([name, value]) => ({ id: `${name}=${value}`, name, value }));
  const locator: ResolvedAccessibleLocator = {
    id: "policy-target",
    ...(target.role !== undefined ? { role: target.role } : {}),
    ...(target.accessibleName !== undefined ? { accessibleName: target.accessibleName } : {}),
    features,
    contexts: []
  };
  return matchNativeLocator(screen, vocabulary, locator, options);
}

/** Match a UJG ObservationBinding list (conjunction within each binding, union across bindings). */
export function matchNativeObservation(
  screen: RecognizedNativeScreen,
  vocabulary: NativeQueryVocabulary,
  bindings: readonly ResolvedObservationBinding[]
): readonly RecognizedNativeNode[] {
  const matched = new Set<string>();
  for (const binding of bindings) {
    for (const node of screen.nodes) {
      if (binding.locators.every((locator) => matchesLocatorNode(screen, vocabulary, node, locator, true))) {
        matched.add(node.key);
      }
    }
  }
  return screen.nodes.filter((node) => matched.has(node.key));
}

/** Prefer semantic UJG roles over raw native class/type names when synthesizing a locator. */
function preferredRole(node: RecognizedNativeNode): string | undefined {
  return node.roles.find((role) => !role.includes(".") && !role.startsWith("XCUIElementType")) ?? node.roles[0];
}

function stableFeatures(screen: RecognizedNativeScreen, node: RecognizedNativeNode): Record<string, string> {
  const keys = screen.platform === "android" ? ["resource-id"] : ["name"];
  const features: Record<string, string> = {};
  for (const key of keys) {
    const value = node.attributes[key];
    if (value) features[key] = value;
  }
  return features;
}

/** Synthesize a unique DerivedLocator for `node` if the platform vocabulary can address it unambiguously. */
export function synthesizeNativeLocator(
  screen: RecognizedNativeScreen,
  vocabulary: NativeQueryVocabulary,
  node: RecognizedNativeNode,
  { requireVisible = true }: Readonly<{ requireVisible?: boolean }> = {}
): DerivedLocator | undefined {
  const role = preferredRole(node);
  if (!role) return undefined;
  const idFeatures = stableFeatures(screen, node);
  const candidates: Extract<DerivedLocator, { role: string }>[] = [];
  if (Object.keys(idFeatures).length) candidates.push({ role, features: idFeatures });
  if (node.name) candidates.push({ role, accessibleName: node.name, features: {} });
  if (node.name && Object.keys(idFeatures).length) candidates.push({ role, accessibleName: node.name, features: idFeatures });
  const allFeatures = Object.fromEntries(vocabulary.features.flatMap((name) => {
    const value = node.attributes[name];
    return value && name !== vocabulary.roleAttribute && name !== vocabulary.visibleAttribute ? [[name, value]] : [];
  }));
  if (Object.keys(allFeatures).length) {
    candidates.push({ role, ...(node.name ? { accessibleName: node.name } : {}), features: allFeatures });
  }
  for (const candidate of candidates) {
    const found = matchNativeTarget(screen, vocabulary, candidate, { requireVisible });
    if (found.length === 1 && found[0]!.key === node.key) return candidate;
  }
  return undefined;
}

export function describeNativeNode(node: RecognizedNativeNode): string {
  const role = preferredRole(node) ?? node.nativeType;
  const id = node.attributes["resource-id"] ?? node.attributes.name;
  return node.name ? `${role} "${node.name}"` : id ? `${role} (${id})` : role;
}
