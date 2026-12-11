import { immutableSnapshot } from "@journey-mesh/core";
import type { ResolverSelection } from "@journey-mesh/plugin";
import type { CheckProvider } from "./planner/checks.js";
import type { ConditionAssumptions } from "./planner/conditions.js";
import type { Resolver } from "./planner/resolver.js";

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

export type CompileUjgJourneyPlanOptions = {
  /** What the resolver plans from: a Scenario IRI for the built-in Scenario resolver. */
  journeyId?: string;
  documentUrl?: URL | string;
  /**
   * The resolver that proposes the paths, by name, with its named policies. Omitted, the built-in
   * Scenario resolver with its defaults. A selection names a resolver and its named policies, never a path.
   */
  resolver?: ResolverSelection;
  /** Resolvers available by name besides the built-in `scenario`, such as a model extension's. */
  resolvers?: Readonly<Record<string, Resolver>>;
  /** Check providers to run on the resolved path, by name. */
  checks?: readonly string[];
  /** Check providers available by name, such as a model extension's. */
  checkProviders?: Readonly<Record<string, CheckProvider>>;
  /** Optional Scenario-scoped boolean premises supplementing intended Conditions (Scenario resolver only). */
  conditionAssumptions?: ConditionAssumptions;
};
export type UjgInput = UjgDocument | ResolvedUjgDocumentGraph | URL | string;

export class UjgCompileError extends Error {
  /** Search may skip a supported-subset limit. A failed kernel postcondition must propagate. */
  get isUnsupportedFeature(): boolean { return this.code === "unsupported-feature"; }

  constructor(readonly code: "invalid-document" | "unsupported-feature" | "unsupported-version" | "import-error", message: string, options?: ErrorOptions) {
    super(`${code}: ${message}`, options);
    this.name = "UjgCompileError";
  }
}

export function invalid(message: string): never { throw new UjgCompileError("invalid-document", message); }
export function unsupported(message: string): never { throw new UjgCompileError("unsupported-feature", message); }
export function types(node: Pick<UjgNode, "@type">): string[] {
  return Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
}
export function snapshot<T>(value: T): T {
  return immutableSnapshot(value) as T;
}

export function canonicalNode(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalNode).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonicalNode(item)}`).join(",")}}`;
  return JSON.stringify(value);
}

/** A UJG document as written to disk, edited node by node. */
export type UjgJsonDocument = Record<string, unknown> & { nodes: Record<string, unknown>[] };
