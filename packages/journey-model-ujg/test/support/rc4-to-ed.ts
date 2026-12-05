// Mechanical RC4 -> ED translation for equivalence tests: the same nodes and ids, with ED term names. It fails on
// anything it cannot map instead of guessing. Phases and Steps are dropped; Scenarios are not derived here.
import { terms } from "../../src/versions/ed/terms.js";

type Json = Record<string, unknown>;
const rc4Root = "https://ujg.specs.openuji.org/tr/1.0-rc4/ns/";
const edRoot = "https://ujg.specs.openuji.org/ed/ns/";
const modules = new Set(["core", "graph", "surface", "observability", "operability", "l10n", "entry-binding", "effect", "artifact"]);

/** RC4 names whose ED term is not the RC4 name without its `Ref`/`Refs` suffix. */
const renamed: Readonly<Record<string, string>> = {
  entryRefs: "entries", producedRefs: "producedResources", consumedRefs: "consumedResources",
  entryTransitionRefs: "toEntryTransitions", inputModalityRefs: "inputModalities", stepPreviousRef: "previousStep"
};
const valueTerms: Readonly<Record<string, string>> = { Message: "messageValue", EntryBinding: "bindingValue" };
const dropped = new Set(["Phase", "Step"]);

function edContext(url: string): string | undefined {
  if (!url.startsWith(rc4Root)) throw new Error(`Not an RC4 context: ${url}`);
  const file = url.slice(rc4Root.length);
  if (file === "context.jsonld") return `${edRoot}context.jsonld`;
  const module = file.replace(/\.context\.jsonld$/, "");
  if (module === "phase") return undefined;
  if (!modules.has(module)) throw new Error(`No ED module for ${url}`);
  return `${edRoot}${module}.context.jsonld`;
}

function edTerm(key: string, node: Json): string {
  if (key === "value") {
    const type = [node["@type"]].flat().find((item) => typeof item === "string" && item in valueTerms) as string | undefined;
    if (!type) throw new Error(`No ED term for value on ${node["@id"] as string}`);
    return valueTerms[type];
  }
  const candidate = renamed[key] ?? (key.endsWith("Refs") ? [`${key.slice(0, -4)}s`, key.slice(0, -4)].find((name) => name in terms) : key.endsWith("Ref") ? key.slice(0, -3) : key);
  if (!candidate || !(candidate in terms)) throw new Error(`No ED term for ${key} on ${node["@id"] as string}`);
  return candidate;
}

function translateNode(node: Json): Json {
  const result: Json = { "@id": node["@id"], "@type": node["@type"] };
  for (const [key, value] of Object.entries(node)) if (key !== "@id" && key !== "@type") result[edTerm(key, node)] = value;
  if ([node["@type"]].flat().includes("CompositeState") && result.label === undefined) result.label = String(node["@id"]).split(/[:#/]/).at(-1);
  return result;
}

export function rc4ToEd(document: Json): Json {
  const contexts = [document["@context"]].flat() as string[];
  const nodes = (document.nodes as Json[]).filter((node) => ![node["@type"]].flat().some((type) => dropped.has(type as string)));
  return {
    "@context": contexts.map(edContext).filter((url): url is string => url !== undefined),
    "@id": document["@id"], "@type": document["@type"],
    ...(document.imports ? { imports: document.imports } : {}),
    nodes: nodes.map(translateNode)
  };
}
