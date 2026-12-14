// A UJG document in the flat, compact node form the document edge works on. Only the document edge reads it.
export type UjgNode = {
  "@id": string;
  "@type": string | string[];
  label?: string;
  [key: string]: unknown;
};

export type UjgDocument = {
  "@context": string | string[];
  "@id": string;
  "@type": string | string[];
  imports?: string[];
  nodes?: UjgNode[];
  extensions?: Record<string, unknown>;
};

export type ResolvedUjgDocumentGraph = Readonly<{
  kind: "resolved-ujg-document-graph";
  specVersion: string;
  root: UjgDocument;
  documents: readonly Readonly<{ location?: string; document: UjgDocument }>[];
  nodes: readonly UjgNode[];
  nodeSources: Readonly<Record<string, readonly string[]>>;
}>;

export type UjgInput = UjgDocument | ResolvedUjgDocumentGraph | URL | string;

export function types(node: Pick<UjgNode, "@type">): string[] {
  return Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
}

export function canonicalNode(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalNode).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonicalNode(item)}`).join(",")}}`;
  return JSON.stringify(value);
}

/** A UJG document as written to disk, edited node by node. */
export type UjgJsonDocument = Record<string, unknown> & { nodes: Record<string, unknown>[] };
