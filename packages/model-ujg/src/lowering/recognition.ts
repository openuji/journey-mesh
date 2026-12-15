// What an executor is asked to recognize where a path lacks concrete information: the members of one collection. Lowering
// asks for them as it would observe them, and decides nothing about what is found.
import type { MemberRecognition } from "@journey-mesh/execution-model";

import { required, type Id } from "../modules/core.js";
import type { ConcreteScope } from "../instruction.js";
import type { UjgModel } from "../model/model.js";
import type { Recognition } from "../modules/observability.js";
import { resolveAccessibleLocator, resolveStateObservation } from "./resolvers/observability.js";
import { scopeBindings, scopingOf, within } from "./resolvers/scope.js";

/** The members of `collection` in `scope`, matched against `locators`; `arrival` also asks which of them a user starts at. */
export type MemberRequest = Readonly<{ collection: Id; scope: ConcreteScope; locators: readonly Id[]; arrival: boolean }>;

export function lowerRecognition(model: UjgModel, { collection, scope, locators, arrival }: MemberRequest, recognition: Recognition): MemberRecognition {
  const member = required(model.graph.vertices, required(model.graph.stateCollections, collection, "StateCollection").member, "State or CompositeState");
  const { enclosing } = scopingOf(model, recognition, scope);
  const { bindings } = resolveStateObservation(model, member, `Members of ${collection}`).target;
  return {
    collection, arrival, within: enclosing,
    members: scopeBindings(bindings, { enclosing }),
    qualifiers: locators.map((id) => within(resolveAccessibleLocator(model, id), enclosing))
  };
}
