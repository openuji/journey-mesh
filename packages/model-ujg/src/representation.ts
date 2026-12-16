// Immutable concrete information: what a caller supplies, and what is read for one relationship. Structural expectations
// and recognition are validated independently; contradictions are evidence of disagreement, never edits to expected
// Graph relationships.
import { canonicalJson } from "@journey-mesh/core";
import { concreteStructure, knownMembers, type ConcreteStructure } from "./graph/concrete.js";
import type { GraphModel } from "./graph/model.js";
import { sameScope, scopeKey } from "./graph/position.js";
import { recognitionInformation, type ObservabilityModel, type Recognition } from "./modules/observability.js";

export type RepresentationInput = Readonly<{ structure?: ConcreteStructure; recognition?: Recognition }>;
export type Representation = Readonly<{ structure: ConcreteStructure; recognition: Recognition; disagreements: readonly string[] }>;

export function representationInformation(model: Readonly<{ graph: GraphModel; observability: ObservabilityModel }>, input: RepresentationInput = {}): Representation {
  const structure = concreteStructure(model.graph, input.structure);
  const recognition = recognitionInformation(model.graph, model.observability, input.recognition);
  const expected = knownMembers(model.graph, structure);
  const disagreements = expected.filter((member) => recognition.some((item) => item.collection === member.collection && sameScope(item.scope, member.scope)
    && item.complete && !item.members.some((item) => item.key === member.key)))
    .map((member) => `Expected member ${member.key} of ${member.collection} is absent from completely recognized structure in ${scopeKey(member.scope)}`);
  return Object.freeze({ structure, recognition, disagreements: Object.freeze([...new Set(disagreements)]) });
}

const union = <T>(held: readonly T[] = [], found: readonly T[] = []): readonly T[] => [...new Map([...held, ...found].map((item) => [canonicalJson(item), item])).values()];

/** Both inputs as one: what both say is said once, and what they say differently is refused when it is validated. */
export function combinedInput(held: RepresentationInput, found: RepresentationInput): RepresentationInput {
  const structure = Object.fromEntries(Object.keys({ ...held.structure, ...found.structure }).map((name) => {
    const key = name as keyof ConcreteStructure;
    return [key, union<unknown>(held.structure?.[key], found.structure?.[key])];
  }));
  return { structure, recognition: union(held.recognition, found.recognition) };
}
