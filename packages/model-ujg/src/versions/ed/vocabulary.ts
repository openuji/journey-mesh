// Reads an ED JSON-LD document into the flat, compact node form the rest of the binding uses: ED contexts only,
// keyword aliases resolved, embedded node objects flattened by identifier and node IRIs made absolute. It implements
// the subset of JSON-LD that UJG ED documents use; anything outside it is unsupported rather than guessed.
import { canonicalJson } from "@journey-mesh/core";
import { type UjgDocument, type UjgNode } from "../../document.js";
import { invalid, unsupported, UjgCompileError } from "../../errors.js";
import { classes, contextRoot, modules, prefixes, terms, type EdModule, type Term } from "./terms.js";

export { specCommit, specVersion } from "./terms.js";

type StandardModule = "observability" | "operability";

const standardSpecs: readonly Readonly<{ module: StandardModule; name: string; type: string }>[] = [
  { module: "observability", name: "keyboard", type: "InputModality" },
  { module: "observability", name: "pointer", type: "InputModality" },
  ...["nextStop", "previousStop", "nextItem", "previousItem", "firstItem", "lastItem"].map((name) => ({ module: "operability" as const, name, type: "FocusMoveKind" })),
  ...["pointAt", "nextPage", "previousPage"].map((name) => ({ module: "operability" as const, name, type: "MoveKind" })),
  ...["forward", "backward"].map((name) => ({ module: "operability" as const, name, type: "MaterializationDirection" }))
];

/** Normative ED IRI of a standard Observability or Operability individual. */
export const standardIri = (module: StandardModule, name: string): string => `${contextRoot}${module}#${name}`;

/** Standard individuals under their normative ED IRIs, for document-graph indexing and structural validation. */
export const standardNodes: readonly UjgNode[] = standardSpecs.map(({ module, name, type }) => ({
  "@id": standardIri(module, name), "@type": type
}));

const internalStandardIds = new Map(standardSpecs.map(({ module, name }) => [standardIri(module, name), `${module}:${name}`]));
const internalStandardIdSet = new Set(internalStandardIds.values());

/** Normalize a normative ED standard individual IRI to the internal compact identifier used by execution plans. */
export const internalStandardId = (iri: string): string => internalStandardIds.get(iri) ?? iri;

/** Whether `iri` lies in a reserved ED standard individual namespace (`observability#` or `operability#`). */
export const isReservedStandardIri = (iri: string): boolean =>
  iri.startsWith(`${contextRoot}observability#`) || iri.startsWith(`${contextRoot}operability#`);

/** Whether `iri` collides with an internal compact standard identifier. */
export const isInternalStandardId = (iri: string): boolean => internalStandardIdSet.has(iri);

/** The `@context` URL of one ED module. */
const edContextPattern = /^https:\/\/ujg\.specs\.openuji\.org\/ed\/ns\/([^/?#]+)\.context\.jsonld$/;
/** A `@context` URL of a frozen release, which this binding no longer reads. */
const releaseContextPattern = /^https:\/\/ujg\.specs\.openuji\.org\/tr\/([^/?#]+)\/ns\//;

type Context = Readonly<{ modules: ReadonlySet<EdModule>; base?: string; urls: readonly string[] }>;
type Flat = Map<string, UjgNode>;

export function parseEdDocument(input: unknown): UjgDocument {
  const source = object(input, "UJG document");
  const context = readContext(source["@context"]);
  const nodes: Flat = new Map();
  const id = absolute(identity(source, "document"), context, "document");
  for (const key of Object.keys(source)) if (!["@context", "id", "@id", "type", "@type", "nodes", "imports", "extensions"].includes(key)) unsupported(`Unsupported document property ${key}`);
  const documentTypes = typeList(source, id);
  if (!documentTypes.includes("UJGDocument")) invalid(`${id} must have @type UJGDocument`);
  checkExtensions(source.extensions, id);
  if (source.nodes !== undefined && !Array.isArray(source.nodes)) invalid(`${id}.nodes must be an array`);
  for (const value of source.nodes ?? []) flatten(value, context, nodes);
  const imports = source.imports === undefined ? undefined : importReferences(source.imports, `${id}.imports`);
  return {
    "@context": [...context.urls], "@id": id, "@type": documentTypes.length === 1 ? documentTypes[0] : documentTypes,
    ...(imports ? { imports: [...imports] } : {}),
    ...(source.extensions !== undefined ? { extensions: source.extensions as Record<string, unknown> } : {}),
    nodes: [...nodes.values()]
  };
}

function object(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(`${what} must be an object`);
  return value as Record<string, unknown>;
}

function readContext(value: unknown): Context {
  const entries = typeof value === "string" ? [value] : value;
  if (!Array.isArray(entries) || !entries.length) invalid("UJG document must declare its @context URLs");
  const declared = new Set<EdModule>();
  const urls: string[] = [];
  let base: string | undefined;
  for (const entry of entries) {
    if (typeof entry !== "string") { base = readBase(entry, base); continue; }
    contextModules(entry).forEach((module) => declared.add(module));
    urls.push(entry);
  }
  if (!declared.has("core")) invalid("Core context is required");
  return { modules: declared, urls, ...(base === undefined ? {} : { base }) };
}

/** The aggregate context combines core, graph, surface and runtime; this binding reads no runtime terms. */
const aggregateModules: readonly EdModule[] = ["core", "graph", "surface"];

function contextModules(url: string): readonly EdModule[] {
  if (url === `${contextRoot}context.jsonld`) return aggregateModules;
  const release = releaseContextPattern.exec(url)?.[1];
  if (release) throw new UjgCompileError("unsupported-version", `UJG ${release} is no longer supported; migrate to the ED`);
  const name = edContextPattern.exec(url)?.[1];
  if (!name) unsupported(`Unknown ED context ${url}`);
  if (!(modules as readonly string[]).includes(name)) unsupported(`ED module ${name} is not supported by this binding`);
  return [name as EdModule];
}

/** The only inline context this binding reads is a single `@base`, so that relative IRIs have a defined base. */
function readBase(entry: unknown, previous: string | undefined): string {
  const inline = entry && typeof entry === "object" && !Array.isArray(entry) ? entry as Record<string, unknown> : undefined;
  const keys = inline ? Object.keys(inline) : [];
  if (!inline || keys.length !== 1 || keys[0] !== "@base") unsupported("Inline contexts other than one @base are not supported");
  if (previous !== undefined) unsupported("Only one inline @base is supported");
  const base = inline["@base"];
  if (typeof base !== "string" || !URL.canParse(base)) invalid("@base must be an absolute IRI");
  return base;
}

function identity(value: Record<string, unknown>, what: string): string {
  if (value.id !== undefined && value["@id"] !== undefined) invalid(`A ${what} cannot use both id and @id`);
  const id = value.id ?? value["@id"];
  if (id === undefined) unsupported(`A ${what} without an id (a blank node) is not supported`);
  if (typeof id !== "string") invalid(`A ${what} id must be a string`);
  return id;
}

function typeList(value: Record<string, unknown>, id: string): string[] {
  if (value.type !== undefined && value["@type"] !== undefined) invalid(`${id} cannot use both type and @type`);
  const declared = value.type ?? value["@type"];
  const list = typeof declared === "string" ? [declared] : declared;
  if (!Array.isArray(list) || !list.length || list.some((type) => typeof type !== "string" || !type)) invalid(`${id} must declare @type`);
  return [...new Set(list as string[])].sort();
}

/** An absolute IRI: compact IRIs with a declared ED context prefix are expanded, relative references resolve against `@base`. */
function absolute(value: string, context: Context, where: string): string {
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(value)?.[1];
  if (scheme !== undefined && Object.hasOwn(prefixes, scheme)) {
    const module = prefixes[scheme]!;
    if (!context.modules.has(module)) invalid(`${where}: prefix ${scheme}: requires its ED ${module} context`);
    return `${contextRoot}${module}#${value.slice(scheme.length + 1)}`;
  }
  if (scheme !== undefined) return value;
  if (context.base === undefined) unsupported(`${where}: relative IRI ${JSON.stringify(value)} requires an explicit @base`);
  if (!URL.canParse(value, context.base)) invalid(`${where}: invalid IRI ${JSON.stringify(value)}`);
  return new URL(value, context.base).href;
}

/** Records a node object and the node objects embedded in it; returns its identifier. */
function flatten(value: unknown, context: Context, nodes: Flat): string {
  const source = object(value, "Each node");
  const id = absolute(identity(source, "node"), context, "node");
  const nodeTypes = typeList(source, id);
  for (const type of nodeTypes) requireClass(type, context, id);
  const node: UjgNode = { "@id": id, "@type": nodeTypes.length === 1 ? nodeTypes[0] : nodeTypes };
  for (const [key, item] of Object.entries(source)) {
    if (["id", "@id", "type", "@type"].includes(key)) continue;
    node[key] = property(key, item, { context, nodes, id });
  }
  record(node, nodes);
  return id;
}

function requireClass(type: string, context: Context, id: string): void {
  const module = classes[type];
  if (!module) unsupported(`${id}: unsupported compact class ${type}`);
  if (!context.modules.has(module)) invalid(`${id}: class ${type} requires its ED ${module} context`);
}

type Scope = Readonly<{ context: Context; nodes: Flat; id: string }>;

function property(key: string, value: unknown, scope: Scope): unknown {
  const term = Object.hasOwn(terms, key) ? terms[key] : undefined;
  if (!term || term.kind === "nodes") unsupported(`${scope.id}: unsupported property ${key}`);
  if (!scope.context.modules.has(term.module)) invalid(`${scope.id}.${key} requires its ED ${term.module} context`);
  if (term.kind === "json") { checkExtensions(value, scope.id); return value; }
  if (term.kind === "literal") return literal(term, value, `${scope.id}.${key}`);
  return reference(term, value, scope, `${scope.id}.${key}`);
}

function literal(term: Term, value: unknown, where: string): unknown {
  if (!term.set) return value;
  const list = Array.isArray(value) ? value : [value];
  if (list.some((item) => typeof item !== "string")) invalid(`${where} must contain strings`);
  return [...new Set(list as string[])].sort();
}

/** One IRI, or a sorted set of IRIs: JSON-LD values are unordered unless a context declares a list. */
function reference(term: Term, value: unknown, scope: Scope, where: string): string | string[] {
  const ids = (Array.isArray(value) ? value : [value]).map((item) => {
    if (typeof item === "string") return absolute(item, scope.context, where);
    if (item && typeof item === "object" && !Array.isArray(item)) return flatten(item, scope.context, scope.nodes);
    invalid(`${where} must contain IRI references or node objects`);
  });
  const unique = [...new Set(ids)].sort();
  return term.set || Array.isArray(value) ? unique : unique[0];
}

/**
 * Imports as written. The loader resolves a relative import against the importing document's source location, which
 * only it knows; a local `@base` does not move imports.
 */
function importReferences(value: unknown, where: string): string[] {
  const list = Array.isArray(value) ? value : [value];
  if (list.some((item) => typeof item !== "string" || !item.length)) invalid(`${where} must contain IRI references`);
  return [...new Set(list as string[])].sort();
}

/** JSON-LD merges repeated node objects; this binding accepts a repeat only when it says the same thing. */
function record(node: UjgNode, nodes: Flat): void {
  const previous = nodes.get(node["@id"]);
  if (previous && canonicalJson(previous) !== canonicalJson(node)) unsupported(`${node["@id"]}: split or conflicting node definitions are not supported`);
  nodes.set(node["@id"], node);
}

function checkExtensions(value: unknown, id: string): void {
  if (value === undefined) return;
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(`${id}.extensions must be an object`);
  for (const [key, item] of Object.entries(value)) {
    if (!/[.:]/.test(key) || !item || typeof item !== "object" || Array.isArray(item)) invalid(`${id}.extensions.${key} must be a namespaced object`);
  }
}
