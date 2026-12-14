// Library-supplied immutable information. Structural expectations and recognition are validated independently;
// contradictions are evidence of disagreement, never edits to expected Graph relationships.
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
