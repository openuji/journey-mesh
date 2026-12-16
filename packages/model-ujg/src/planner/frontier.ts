// The frontier of a resolution: the first concrete information it lacks to go on. Resolvers report it instead of failing,
// the verifier authorizes it before anything is asked for it, and the binding that acquires it validates whatever comes back. Nothing here recognizes or
// executes anything: a frontier only names what is missing, in the Graph's terms, so that missing is never absence.
import { allocationOrder, ancestry, type Configuration, type JourneyOccurrence } from "../graph/configuration.js";
import type { Direction } from "../graph/edges.js";
import { collectionOf } from "../graph/model.js";
import { sameScope, scopeOf, type ConcretePosition, type ConcreteScope } from "../graph/position.js";
import type { UjgModel } from "../model/model.js";
import type { Id } from "../modules/core.js";
import type { Candidate, KernelView } from "./kernel.js";
import { currentRequirements, type MemberRequirement, type Qualified } from "./members.js";

/** The members of one collection in one scope, with the locators each member is to be matched against. */
type Members = Readonly<{ collection: Id; scope: ConcreteScope; locators: readonly Id[] }>;

/**
 * What a resolution needs next. Each kind names a different gap, and none of them moves anywhere:
 * - `arrival`: an entry exposed a collection and its stay, at `vertex`, has no member yet.
 * - `objective`: a requirement sits on a collection nothing was recognized in.
 * - `entering`: an authorized movement enters a collection whose destinations are unknown.
 * - `selection`: an authorized movement enters the entry an EntrySelector selects, and none was supplied.
 */
export type Frontier =
  | (Members & Readonly<{ kind: "arrival"; entry: Id; vertex: Id }>)
  | (Members & Readonly<{ kind: "objective" }>)
  | (Members & Readonly<{ kind: "entering"; source: ConcretePosition; transition: Id; direction?: Direction }>)
  | Readonly<{ kind: "selection"; source: ConcretePosition; selector: Id }>;

/** The locators that every member of `collection` is to be matched against: what the requirements and every ObservableCondition on it ask. */
export const locatorsOf = (model: UjgModel, collection: Id, requirements: readonly MemberRequirement[]): readonly Id[] => [...new Set([
  ...requirements.filter((item) => item.collection === collection).flatMap((item) => item.locators),
  ...[...model.observability.observableConditions.values()].filter((item) => item.collection === collection).flatMap((item) => item.locators)
])];

function outermostArrival(model: UjgModel, configuration: Configuration, stays: readonly JourneyOccurrence[], requirements: readonly MemberRequirement[]): Frontier | undefined {
  const [stay] = stays.filter((item) => item.status === "active" && item.member === undefined && collectionOf(model.graph, item.vertex))
    .sort((left, right) => ancestry(configuration, left.id).length - ancestry(configuration, right.id).length || allocationOrder(left.id) - allocationOrder(right.id));
  if (!stay) return undefined;
  const { id: collection } = collectionOf(model.graph, stay.vertex)!;
  return { kind: "arrival", collection, vertex: stay.vertex, scope: scopeOf(configuration, stay), entry: stay.entry, locators: locatorsOf(model, collection, requirements) };
}

/** The outermost unidentified collection stay in the `ancestry()` of `stays`, ignoring unrelated co-present subtrees. */
export function arrivalInAncestry(model: UjgModel, configuration: Configuration, stays: readonly JourneyOccurrence[], requirements: readonly MemberRequirement[]): Frontier | undefined {
  const related = new Map<string, JourneyOccurrence>();
  for (const stay of stays) for (const item of ancestry(configuration, stay.id)) related.set(item.id, item);
  return outermostArrival(model, configuration, [...related.values()], requirements);
}

/** The first stay at a collection with no member: a stay is identified before the stays inside it, so the outermost comes first. */
const arrivalOf = (model: UjgModel, configuration: Configuration, requirements: readonly MemberRequirement[]): Frontier | undefined =>
  outermostArrival(model, configuration, [...configuration.journeys.values()], requirements);

/** The first unsatisfied requirement, outermost first, on a collection in which nothing was recognized. */
export function objectiveOf(model: UjgModel, kernel: KernelView, configuration: Configuration, requirements: readonly MemberRequirement[], qualified?: Qualified): Frontier | undefined {
  const pending = currentRequirements(model, kernel.representation.recognition, configuration, requirements, qualified).find((item) => item.status === "unknown" && !item.satisfied);
  if (!pending) return undefined;
  const { collection } = pending.requirements[0]!;
  return { kind: "objective", collection, scope: scopeOf(configuration, pending.source), locators: locatorsOf(model, collection, requirements) };
}

/**
 * The first concrete information `configuration` lacks, whichever movement is taken next: an arrival, which every
 * stay inside depends on, and then a requirement. What a movement lacks is `movementFrontier`.
 */
export const frontierOf = (model: UjgModel, kernel: KernelView, configuration: Configuration, requirements: readonly MemberRequirement[]): Frontier | undefined =>
  arrivalOf(model, configuration, requirements) ?? objectiveOf(model, kernel, configuration, requirements);

/** What `candidate` lacks before it can be taken, if concrete information is all it lacks. */
export function movementFrontier(model: UjgModel, requirements: readonly MemberRequirement[], { unknown, from, edge, direction }: Candidate): Frontier | undefined {
  if (unknown === undefined) return undefined;
  if (unknown.kind === "selection") return { kind: "selection", source: unknown.source, selector: unknown.selector };
  const { vertexOccurrence: _stay, ...source } = from;
  return { kind: "entering", collection: unknown.collection, scope: unknown.scope, locators: locatorsOf(model, unknown.collection, requirements), source, transition: edge, ...(direction ? { direction } : {}) };
}

/**
 * What an ObservableCondition that guards one of `candidates` needs: the members of its collection, where the member it
 * is judged at is established and nothing was recognized there. An established identity says nothing of what holds of it.
 */
export function guardFrontier(model: UjgModel, kernel: KernelView, configuration: Configuration, candidates: readonly Candidate[], requirements: readonly MemberRequirement[]): Frontier | undefined {
  for (const { guard, source } of candidates) {
    const condition = guard === undefined ? undefined : model.observability.observableConditions.get(guard);
    const stay = condition && ancestry(configuration, source).find((item) => item.member?.collection === condition.collection);
    if (!stay) continue;
    const scope = scopeOf(configuration, stay);
    if (kernel.representation.recognition.some((item) => item.collection === condition!.collection && sameScope(item.scope, scope))) continue;
    return { kind: "objective", collection: condition!.collection, scope, locators: locatorsOf(model, condition!.collection, requirements) };
  }
  return undefined;
}

/** The same missing information, in the same place, whatever each asks to have it matched against. */
export const sameAddress = (left: Frontier | undefined, right: Frontier | undefined): boolean => {
  const address = (frontier: Frontier | undefined) => JSON.stringify(frontier && { ...frontier, locators: undefined, session: undefined });
  return address(left) === address(right);
};

const scopeName = (scope: ConcreteScope) => scope.map(({ journey, member }) => (member ? `${journey}(${member.key})` : journey)).join(" / ");

/** Where the information is missing, for a diagnostic. */
export const describeFrontier = (frontier: Frontier): string =>
  frontier.kind === "selection" ? `the entry ${frontier.selector} selects at ${frontier.source.vertex} in ${scopeName(frontier.source.scope)}` : `${frontier.collection} in ${scopeName(frontier.scope)}`;
