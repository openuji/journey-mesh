// Core rules: the checks every node gets from the term tables, whichever module defines its class and properties.
import { types } from "../../../document.js";
import { invalid } from "../../../errors.js";
import { has, node, refs, type NodeRule } from "../graph.js";
import { terms } from "../terms.js";

/** Reference properties that may hold several values although their context declares no set. */
const plural = new Set(["conditions"]);

/** Every property sits on a class in its domain and references nodes of its range. */
const checkTerms: NodeRule = (item, graph) => {
  for (const [key, value] of Object.entries(item)) {
    const term = Object.hasOwn(terms, key) ? terms[key] : undefined;
    if (!term) continue;
    if (term.domain && !term.domain.some((type) => has(item, type))) invalid(`${item["@id"]}.${key} is on the wrong node type`);
    if (term.kind !== "reference") continue;
    if (!term.set && !plural.has(key) && refs(value).length !== 1) invalid(`${item["@id"]}.${key} must be one IRI reference`);
    for (const ref of refs(value)) node(graph.index, ref, term.range);
  }
};

const checkLabel: NodeRule = (item) => {
  if (item.label !== undefined && typeof item.label !== "string") invalid(`${item["@id"]}.label must be one string`);
};

/** The properties nodes of each class must declare, as a rule of the module that defines the classes. */
export const requires = (required: Readonly<Record<string, readonly string[]>>): NodeRule => (item) => {
  for (const type of types(item)) for (const key of required[type] ?? []) {
    if (item[key] === undefined || (Array.isArray(item[key]) && !(item[key] as unknown[]).length)) invalid(`${item["@id"]}.${key} is required`);
  }
};

export const coreNodeRules: readonly NodeRule[] = [checkTerms, checkLabel];
