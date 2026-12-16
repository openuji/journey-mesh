// Experimental and test-local: a semantic situation is an occurrence tree with the concrete evidence held about it,
// and nothing else. Its kernel is derived from it on every call and never kept. `retained` is the hypothesis under test.
import type { RecognizedMembers } from "@journey-mesh/plugin";

import { integrate } from "../../src/acquisition.js";
import type { ConcreteStructure } from "../../src/graph/concrete.js";
import type { Configuration } from "../../src/graph/configuration.js";
import { sameScope, scopeOf, type ConcretePosition, type ConcreteScope } from "../../src/graph/position.js";
import type { UjgModel } from "../../src/model/model.js";
import { movementFrontier, sameFrontier, type Frontier } from "../../src/planner/frontier.js";
import { createKernel, type Candidate } from "../../src/planner/kernel.js";
import type { ConcreteFrontier } from "../../src/planner/resolver.js";
import type { RepresentationInput } from "../../src/representation.js";

export type Situation = Readonly<{ configuration: Configuration; representation: RepresentationInput }>;
export type Resolved = Situation & Readonly<{ taken: Candidate }>;

/** What `situation` lacks before one of the movements it offers can be taken. */
export const frontiersOf = (model: UjgModel, { configuration, representation }: Situation): readonly Frontier[] =>
  createKernel(model, representation).candidates(configuration).flatMap((candidate) => movementFrontier(model, [], candidate) ?? []);

/**
 * `situation` with what was recognized at one of its own frontiers. That the frontier is its own shows only that the
 * information is needed now: a frontier's address is timeless, so nothing shows when `recognized` was observed. The
 * caller is assumed to recognize synchronously, after `situation` was resolved and before its successor is.
 */
export function establish(model: UjgModel, situation: Situation, frontier: ConcreteFrontier, recognized: RecognizedMembers): Situation {
  const { session: _session, ...asked } = frontier;
  if (!frontiersOf(model, situation).some((own) => sameFrontier(own, asked))) throw new Error("The situation does not ask for this information");
  const representation = integrate(model, frontier, recognized, situation.representation).representation as RepresentationInput;
  return Object.freeze({ configuration: situation.configuration, representation });
}

/** The successor of `situation` through the one permitted movement `pick` names, with what `retained` keeps of its evidence. */
export function resolve(model: UjgModel, situation: Situation, pick: (candidate: Candidate) => boolean): Resolved {
  const kernel = createKernel(model, situation.representation);
  const [taken, ...more] = kernel.permittedMoves(situation.configuration).filter(pick);
  if (!taken || more.length) throw new Error(`The relationship names ${more.length + (taken ? 1 : 0)} permitted movements`);
  const after = kernel.apply(situation.configuration, taken);
  return Object.freeze({ configuration: after, representation: retained(situation.representation, situation.configuration, after), taken });
}

/** The Journey occurrence whose own scope `scope` is. */
function holderOf(configuration: Configuration, scope: ConcreteScope): string | undefined {
  const holders = [...configuration.journeys.values()].filter((item) => sameScope(scopeOf(configuration, item), scope));
  if (holders.length > 1) throw new Error("Several Journey occurrences hold one scope");
  return holders[0]?.id;
}

type Fact = Readonly<{ scope: ConcreteScope }> | Readonly<{ source: ConcretePosition }>;

/** The hypothesis, not a rule: evidence about a scope still applies after a movement while the same Journey occurrence holds that scope. */
export function retained({ structure = {}, recognition = [] }: RepresentationInput, before: Configuration, after: Configuration): RepresentationInput {
  const applies = (fact: Fact) => {
    const scope = "scope" in fact ? fact.scope : fact.source.scope;
    const holder = holderOf(before, scope);
    return holder !== undefined && holder === holderOf(after, scope);
  };
  const facts = Object.entries(structure).map(([name, stated]) => [name, (stated as readonly Fact[]).filter(applies)]);
  return { structure: Object.fromEntries(facts) as ConcreteStructure, recognition: recognition.filter(applies) };
}
