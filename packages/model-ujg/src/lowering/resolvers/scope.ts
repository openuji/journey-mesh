// Where an observation lies. The members around a stay, and the one it is at, were recognized on the page, so an
// observation is made inside them and at it, never anywhere else that the same locators would match.
import type { ResolvedAccessibleLocator, ResolvedObservationBinding, ResolvedStateObservationTarget } from "@journey-mesh/execution-model";

import type { ConcreteMember, ConcreteScope } from "../../instruction.js";
import type { UjgModel } from "../../model/model.js";
import { locatedAround, type LocatedMember, type Recognition } from "../../modules/observability.js";
import { resolveAccessibleLocator } from "./observability.js";

/** The locators of the members around an observation, outermost first, and of the member it is at. */
export type Scoping = Readonly<{ enclosing: readonly ResolvedAccessibleLocator[]; own?: ResolvedAccessibleLocator }>;

function locatorOf(model: UjgModel, { member, locator }: LocatedMember): ResolvedAccessibleLocator {
  if ("declared" in locator) return resolveAccessibleLocator(model, locator.declared);
  const { role, accessibleName, features } = locator;
  return {
    id: `urn:journey-mesh:member:${encodeURIComponent(member.collection)}:${encodeURIComponent(member.key)}`, label: member.key, role,
    ...(accessibleName === undefined ? {} : { accessibleName }),
    features: Object.entries(features).map(([name, value]) => ({ id: `${name}=${value}`, label: name, name, value })), contexts: []
  };
}

/** How the stay at `member`, inside `scope`, is found on the page. */
export function scopingOf(model: UjgModel, recognition: Recognition, scope: ConcreteScope, member?: ConcreteMember): Scoping {
  const { enclosing, own } = locatedAround(model.graph, recognition, scope, member);
  return { enclosing: enclosing.map((item) => locatorOf(model, item)), ...(own ? { own: locatorOf(model, own) } : {}) };
}

/** A locator inside the members around it. */
export const within = (locator: ResolvedAccessibleLocator, enclosing: readonly ResolvedAccessibleLocator[]): ResolvedAccessibleLocator =>
  enclosing.length ? { ...locator, contexts: [...enclosing, ...locator.contexts] } : locator;

/** The bindings, each located inside the enclosing members and conjoined with the member it is at. */
export function scopeBindings(bindings: readonly ResolvedObservationBinding[], { enclosing, own }: Scoping): readonly ResolvedObservationBinding[] {
  if (!enclosing.length && !own) return bindings;
  return bindings.map((binding) => ({ ...binding, locators: [...binding.locators, ...(own ? [own] : [])].map((locator) => within(locator, enclosing)) }));
}

export const scopeTarget = ({ observation, expectedMatchCount, bindings }: ResolvedStateObservationTarget, scoping: Scoping): ResolvedStateObservationTarget =>
  ({ observation: { ...observation, bindings: scopeBindings(observation.bindings, scoping) }, expectedMatchCount, bindings: scopeBindings(bindings, scoping) });
