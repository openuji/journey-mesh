// Scenario-owned path selection for shared fixture and experience member objectives.
import { unsupported } from "../../../errors.js";
import { candidateKey } from "../../../graph/candidates.js";
import type { Configuration, OccurrenceId } from "../../../graph/configuration.js";
import { configurationKey } from "../../../graph/identity.js";
import type { UjgModel } from "../../../model/model.js";
import type { EligibilityResult } from "../../../modules/condition.js";
import { memberSatisfaction, type Recognition } from "../../../modules/observability.js";
import { subjectAfter } from "../../authority.js";
import type { Candidate, KernelView } from "../../kernel.js";
import { currentRequirements, progressOf, type CurrentRequirement, type MemberRequirement } from "../../members.js";
import { breadthFirst, type SearchLimit } from "../../search.js";

/** Where a walk is, with the current occurrence of its Step subject. */
export type WalkPoint = Readonly<{ configuration: Configuration; subject: OccurrenceId }>;
/** What the Step permits at a point, judged by its Conditions. */
type WorkAt = (point: WalkPoint) => EligibilityResult<Candidate>;

/** Required continuation precedence is structural; its concrete endpoint remains a resolver choice. */
export function requiredDestination(recognition: Recognition, candidates: readonly Candidate[], requirements: readonly MemberRequirement[]): Candidate {
  if (candidates.length === 1) return candidates[0]!;
  const qualifying = candidates.filter((candidate) => {
    const destinations = [...candidate.targetMember ? [candidate.targetMember] : [], ...candidate.arrivals ?? []];
    const applicable = requirements.filter((requirement) => destinations.some((member) => member.collection === requirement.collection));
    return applicable.length && applicable.every((requirement) => destinations.some((member) => member.collection === requirement.collection && memberSatisfaction(recognition, member, requirement.locators) === true));
  });
  if (qualifying.length !== 1) unsupported(`Unresolved required destination of ${candidates[0]!.edge}: concrete alternatives require further resolution`);
  return qualifying[0]!;
}

const maxConfigurations = 4096;

/** The shortest path to a pending objective's member over the moves the walk itself may take. */
function memberPath(kernel: KernelView, workAt: WorkAt, start: WalkPoint, pending: CurrentRequirement, maxDepth: number): readonly Candidate[] {
  const { matches } = pending;
  const names = pending.requirements.map((item) => item.id).join(", ");
  if (!matches.length) unsupported(`Unresolved member requirement ${names}: no established qualifying member in the current scope`);
  if (matches.length > 1) unsupported(`Ambiguous member requirement ${names}: ${matches.length} qualifying members require further resolution`);
  const cutOff = new Set<SearchLimit>();
  for (const node of breadthFirst<WalkPoint, Candidate>(start, (point) => configurationKey(point.configuration), { maxDepth, maxConfigurations })) {
    for (const { candidate } of workAt(node.state).eligible) {
      if (!candidate.resolvable) continue;
      const configuration = kernel.apply(node.state.configuration, candidate);
      const progress = progressOf(pending, configuration);
      if (progress === "abandoned") continue;
      const limit = node.visit(candidate, { configuration, subject: subjectAfter(configuration, candidate, node.state.subject) });
      if (limit) cutOff.add(limit);
      else if (progress === "reached") return [...node.path(), candidate];
    }
  }
  if (cutOff.size) unsupported(`Unresolved member requirement ${names}: the search for ${matches[0]!.key} stopped at its limit of ${[...cutOff].join(" and ")}`);
  return unsupported(`Unreachable member requirement ${names}: no authorized movement within the Step reaches ${matches[0]!.key}`);
}

/**
 * The eligible move a pending objective directs, or ordinary candidates after already-met member choices are retained.
 * A path found earlier holds until a required continuation, which the walk chooses itself, leads off it.
 */
export function memberPlanner(model: UjgModel, kernel: KernelView, requirements: readonly MemberRequirement[], workAt: WorkAt, maxMoves: number) {
  let path: readonly Candidate[] = [];
  return (point: WalkPoint, candidates: readonly Candidate[]): Readonly<{ directed?: Candidate; offered: readonly Candidate[] }> => {
    const current = currentRequirements(model, kernel.representation.recognition, point.configuration, requirements);
    const pending = current.find((item) => !item.satisfied);
    if (!pending) return { offered: retainingMembers(candidates, current) };
    if (!path.length || !candidates.some((candidate) => candidateKey(candidate) === candidateKey(path[0]!))) path = memberPath(kernel, workAt, point, pending, maxMoves);
    const [directed, ...rest] = path;
    path = rest;
    return { directed, offered: candidates };
  };
}

function retainingMembers(candidates: readonly Candidate[], current: readonly CurrentRequirement[]): readonly Candidate[] {
  return candidates.filter(({ source, from, targetMember }) => !current.some((item) => item.source.id === source && targetMember
    && targetMember.collection === item.requirements[0]!.collection && targetMember.key !== from.member));
}
