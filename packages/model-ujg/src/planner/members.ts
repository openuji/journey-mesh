// Member requirements: what a fixture or an intended predicate asks of a StateCollection, which member that is where a
// Journey stands, and the moves that lead there. Every resolver and replay reads them from here; what is intended, and
// when an objective comes before other work, is the caller's.
import { unsupported } from "../errors.js";
import { ancestry, withinScope, type Configuration, type JourneyOccurrence } from "../graph/configuration.js";
import { configurationKey } from "../graph/identity.js";
import { sameKey, scopeOf, type ConcreteMember } from "../graph/position.js";
import { collectionOf } from "../graph/model.js";
import type { UjgModel } from "../model/model.js";
import type { Id } from "../modules/core.js";
import { qualifyingMembers, type Qualification, type Recognition } from "../modules/observability.js";
import type { Candidate, KernelView } from "./kernel.js";
import { breadthFirst, type SearchLimit, type SearchLimits } from "./search.js";

/** What a Step asks of a StateCollection: a member that satisfies `locators`. `fixture` says that fixture preparation expects it to exist. */
export type MemberRequirement = Readonly<{ id: Id; collection: Id; locators: readonly Id[]; fixture?: true }>;
/** The requirements on one stay, with what recognition makes of them: they are met only by the one member of a complete recognition. */
export type CurrentRequirement = Readonly<{
  source: JourneyOccurrence; requirements: readonly MemberRequirement[]; matches: readonly ConcreteMember[];
  status: Qualification["status"]; recognized: number; satisfied: boolean;
}>;

/** The requirements of a fixture, which maps StateCollections to the locator that recognizes the member to be at. `label` says whose it is. */
export function fixtureMembers(model: UjgModel, label: string, fixture: unknown = {}): readonly MemberRequirement[] {
  if (!fixture || typeof fixture !== "object" || Array.isArray(fixture)) unsupported(`${label} must map StateCollection IRIs to locator IRIs`);
  return Object.entries(fixture).map(([collection, locator]) => {
    if (!model.graph.stateCollections.has(collection)) unsupported(`${label}: unknown StateCollection ${collection}`);
    if (!model.observability.locators.has(locator)) unsupported(`${label}: unknown locator ${String(locator)}`);
    return { id: collection, collection, locators: [locator], fixture: true };
  });
}

/**
 * What `after` makes of an objective taken up at `source`: its Journey reaches the one qualifying member, is still among
 * the members, or has left them.
 */
function progressOf({ source, matches, status }: Pick<CurrentRequirement, "source" | "matches" | "status">, after: Configuration): "reached" | "pending" | "abandoned" {
  const current = after.journeys.get(source.id);
  if (current?.vertex !== source.vertex) return "abandoned";
  return status === "complete" && matches.length === 1 && sameKey(current.member, matches[0]) ? "reached" : "pending";
}

/** The requirements that stays met when their members were established: history, not what holds of them now. */
export type Qualified = ReadonlySet<string>;
const none: Qualified = new Set();

export const qualificationKey = ({ vertexOccurrence }: JourneyOccurrence, { id, locators }: MemberRequirement): string => JSON.stringify([vertexOccurrence, id, locators]);

/** The requirements on the StateCollections Journeys are in, those of an enclosing member before those inside it. */
export function currentRequirements(model: UjgModel, recognition: Recognition, configuration: Configuration, requirements: readonly MemberRequirement[], qualified: Qualified = none): readonly CurrentRequirement[] {
  return [...configuration.journeys.values()].flatMap((source): CurrentRequirement[] => {
    const collection = collectionOf(model.graph, source.vertex);
    const applicable = requirements.filter((item) => item.collection === collection?.id);
    if (!applicable.length) return [];
    const { members: matches, status, recognized } = qualifyingMembers(recognition, applicable[0]!.collection, scopeOf(configuration, source), applicable.flatMap((item) => item.locators));
    const satisfied = progressOf({ source, matches, status }, configuration) === "reached" || applicable.every((item) => qualified.has(qualificationKey(source, item)));
    return [{ source, requirements: applicable, matches, status, recognized, satisfied }];
  }).sort((left, right) => ancestry(configuration, left.source.id).length - ancestry(configuration, right.source.id).length);
}

/**
 * The candidates, of one movement with several concrete destinations, that enter only members the requirements ask for
 * wherever they ask for one. Every entered member counts, chosen or not, so they are read off what the move results in.
 */
export const qualifyingDestinations = (model: UjgModel, kernel: KernelView, before: Configuration, candidates: readonly Candidate[], requirements: readonly MemberRequirement[]): readonly Candidate[] => candidates.filter((candidate) => {
  if (!candidate.resolvable) return false;
  const entered = currentRequirements(model, kernel.representation.recognition, kernel.apply(before, candidate), requirements)
    .filter(({ source }) => source.member && before.journeys.get(source.id)?.vertexOccurrence !== source.vertexOccurrence);
  return entered.length > 0 && entered.every((item) => item.satisfied);
});

/** The moves a resolver allows itself `within` some extent: which it may take at a point, and where one leads. */
export type MemberSearch<P> = Readonly<{ within: string; moves(point: P): readonly Candidate[]; take(point: P, move: Candidate): P; limits: SearchLimits }>;

/** What a complete recognition says of a requirement that nothing qualifies for: the collection is empty, or lacks what a fixture expects. */
const absence = ({ recognized, requirements }: CurrentRequirement) =>
  `; ${recognized === 0 ? "the collection is recognized empty" : `none of ${recognized} recognized members qualifies`}${requirements.some((item) => item.fixture) ? ", so the expected fixture member is absent" : ""}`;

/** The shortest path to the one member an objective asks for, without leaving its StateCollection on the way. */
export function memberPath<P extends Readonly<{ configuration: Configuration }>>(start: P, objective: CurrentRequirement, { within, moves, take, limits }: MemberSearch<P>): readonly Candidate[] {
  const { matches, status } = objective;
  const names = objective.requirements.map((item) => item.id).join(", ");
  if (status === "incomplete") unsupported(`Unresolved member requirement ${names}: incomplete recognition establishes neither the absence nor the uniqueness of a qualifying member`);
  if (!matches.length) unsupported(`Unresolved member requirement ${names}: no established qualifying member in the current scope${status === "complete" ? absence(objective) : ""}`);
  if (matches.length > 1) unsupported(`Ambiguous member requirement ${names}: ${matches.length} qualifying members require further resolution`);
  const cutOff = new Set<SearchLimit>();
  for (const node of breadthFirst<P, Candidate>(start, ({ configuration }) => configurationKey(configuration), limits)) {
    for (const move of moves(node.state)) {
      if (!move.resolvable) continue;
      const next = take(node.state, move);
      const progress = progressOf(objective, next.configuration);
      if (progress === "abandoned") continue;
      const limit = node.visit(move, next);
      if (limit) cutOff.add(limit);
      else if (progress === "reached") return [...node.path(), move];
    }
  }
  if (cutOff.size) unsupported(`Unresolved member requirement ${names}: the search for ${matches[0]!.key} stopped at its limit of ${[...cutOff].join(" and ")}`);
  return unsupported(`Unreachable member requirement ${names}: no authorized movement within ${within} reaches ${matches[0]!.key}`);
}

/** Record only qualifications whose enclosing member objectives are already met. */
export function witnessedRequirements(model: UjgModel, recognition: Recognition, configuration: Configuration, requirements: readonly MemberRequirement[], qualified?: Qualified): readonly Id[] {
  const current = currentRequirements(model, recognition, configuration, requirements, qualified);
  return current.filter((item) => item.satisfied && current.every((outer) => !withinScope(configuration, item.source.id, outer.source.id) || outer.satisfied))
    .flatMap((item) => item.requirements.map((requirement) => requirement.id));
}

/** Unsatisfied objectives may be traversed, but cannot be abandoned by taking an unrelated navigation. */
export function assertMemberProgress(model: UjgModel, recognition: Recognition, before: Configuration, after: Configuration, requirements: readonly MemberRequirement[], qualified?: Qualified): void {
  const pending = currentRequirements(model, recognition, before, requirements, qualified).find((item) => !item.satisfied);
  if (pending && progressOf(pending, after) === "abandoned") unsupported(`Unresolved member requirement ${pending.requirements.map((item) => item.id).join(", ")} was left without selecting a qualifying member`);
}
