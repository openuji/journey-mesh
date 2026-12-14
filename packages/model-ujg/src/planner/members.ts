// Shared qualification and progress checks for member objectives, independently reused by resolution and replay.
import { unsupported } from "../errors.js";
import { ancestry, withinScope, type Configuration, type JourneyOccurrence } from "../graph/configuration.js";
import { sameKey, scopeOf, type ConcreteMember } from "../graph/position.js";
import { collectionOf } from "../graph/model.js";
import type { UjgModel } from "../model/model.js";
import type { Id } from "../modules/core.js";
import { qualifyingMembers, type Recognition } from "../modules/observability.js";

export type MemberRequirement = Readonly<{ id: Id; collection: Id; locators: readonly Id[] }>;
export type CurrentRequirement = Readonly<{ source: JourneyOccurrence; requirements: readonly MemberRequirement[]; matches: readonly ConcreteMember[]; satisfied: boolean }>;

export function memberRequirements(model: UjgModel, intended: readonly Id[], fixtures: readonly MemberRequirement[] = []): readonly MemberRequirement[] {
  return [...fixtures, ...intended.flatMap((id) => {
    const condition = model.observability.observableConditions.get(id);
    return condition ? [{ id, collection: condition.collection, locators: condition.locators }] : [];
  })];
}

/**
 * What `after` makes of an objective taken up at `source`: its Journey reaches the one qualifying member, is still among
 * the members, or has left them.
 */
export function progressOf({ source, matches }: Pick<CurrentRequirement, "source" | "matches">, after: Configuration): "reached" | "pending" | "abandoned" {
  const current = after.journeys.get(source.id);
  if (current?.vertex !== source.vertex) return "abandoned";
  return matches.length === 1 && sameKey(current.member, matches[0]) ? "reached" : "pending";
}

export function currentRequirements(model: UjgModel, recognition: Recognition, configuration: Configuration, requirements: readonly MemberRequirement[]): readonly CurrentRequirement[] {
  return [...configuration.journeys.values()].flatMap((source): CurrentRequirement[] => {
    const collection = collectionOf(model.graph, source.vertex);
    const applicable = requirements.filter((item) => item.collection === collection?.id);
    if (!applicable.length) return [];
    const matches = qualifyingMembers(recognition, applicable[0]!.collection, scopeOf(configuration, source), applicable.flatMap((item) => item.locators));
    return [{ source, requirements: applicable, matches, satisfied: progressOf({ source, matches }, configuration) === "reached" }];
  }).sort((left, right) => ancestry(configuration, left.source.id).length - ancestry(configuration, right.source.id).length);
}

/** Record only qualifications whose enclosing member objectives are already met. */
export function witnessedRequirements(model: UjgModel, recognition: Recognition, configuration: Configuration, requirements: readonly MemberRequirement[]): readonly Id[] {
  const current = currentRequirements(model, recognition, configuration, requirements);
  return current.filter((item) => item.satisfied && current.every((outer) => !withinScope(configuration, item.source.id, outer.source.id) || outer.satisfied))
    .flatMap((item) => item.requirements.map((requirement) => requirement.id));
}

/** Unsatisfied objectives may be traversed, but cannot be abandoned by taking an unrelated navigation. */
export function assertMemberProgress(model: UjgModel, recognition: Recognition, before: Configuration, after: Configuration, requirements: readonly MemberRequirement[]): void {
  const pending = currentRequirements(model, recognition, before, requirements).find((item) => !item.satisfied);
  if (pending && progressOf(pending, after) === "abandoned") unsupported(`Unresolved member requirement ${pending.requirements.map((item) => item.id).join(", ")} was left without selecting a qualifying member`);
}

