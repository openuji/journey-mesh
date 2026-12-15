// What an executor is asked to recognize where a path lacks concrete information: the members of one collection. Lowering
// asks for them as it would observe them, and decides nothing about what is found.
import type { MemberRecognition, SelectionRecognition } from "@journey-mesh/execution-model";

import { unsupported } from "../errors.js";
import { required, type Id } from "../modules/core.js";
import type { ConcretePosition, ConcreteScope } from "../instruction.js";
import type { UjgModel } from "../model/model.js";
import type { Recognition } from "../modules/observability.js";
import { resolveAccessibleLocator, resolveCommandObservation, resolveStateObservation } from "./resolvers/observability.js";
import { memberOf, scopeBindings, scopingOf, within } from "./resolvers/scope.js";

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

/** The entry that `selector` selects at `source` is declared on the object that the Command of its transition is invoked on. */
export function lowerSelection(model: UjgModel, { source, selector }: Readonly<{ source: ConcretePosition; selector: Id }>, recognition: Recognition): SelectionRecognition {
  const offering = [...model.graph.entryTransitions.values()].filter((edge) => edge.entrySelector === selector && edge.sources.includes(source.vertex));
  const commands = [...new Set(offering.map(({ command }) => command))];
  const [command] = commands;
  if (commands.length !== 1 || command === undefined) unsupported(`EntrySelector ${selector} at ${source.vertex} is offered by ${commands.length > 1 ? "transitions of different Commands" : "no Command"}, so no one object says which entry it selects`);
  const scoping = scopingOf(model, recognition, source.scope, memberOf(model.graph, source));
  return { selector, target: scopeBindings(resolveCommandObservation(model, command).bindings, scoping) };
}
