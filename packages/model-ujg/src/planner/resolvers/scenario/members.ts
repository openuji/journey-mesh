// Scenario-owned path selection for shared fixture and experience member objectives.
import { unsupported } from "../../../errors.js";
import { candidateKey } from "../../../graph/candidates.js";
import type { Configuration } from "../../../graph/configuration.js";
import { sameMember, scopeOf } from "../../../graph/concrete.js";
import { configurationKey } from "../../../graph/identity.js";
import type { UjgModel } from "../../../model/model.js";
import { evaluateEligibility, type ConditionContext } from "../../../modules/condition.js";
import { memberSatisfaction, qualifyingMembers, type Recognition } from "../../../modules/observability.js";
import type { Candidate, KernelView } from "../../kernel.js";
import { currentRequirements, type CurrentRequirement, type MemberRequirement } from "../../members.js";
import { recognizedContext } from "../../recognition.js";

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

type SearchNode = Readonly<{ configuration: Configuration; previous?: SearchNode; candidate?: Candidate }>;

function pathTo(node: SearchNode, candidate: Candidate): readonly Candidate[] {
  const path = [candidate];
  for (let previous: SearchNode | undefined = node; previous?.candidate; previous = previous.previous) path.push(previous.candidate);
  return path.reverse();
}

function memberPath(model: UjgModel, kernel: KernelView, start: Configuration, pending: CurrentRequirement, context: ConditionContext): readonly Candidate[] {
  const locators = pending.requirements.flatMap((item) => item.locators);
  const collection = pending.requirements[0]!.collection;
  const matches = qualifyingMembers(kernel.representation.recognition, collection, scopeOf(start, pending.source), locators);
  const names = pending.requirements.map((item) => item.id).join(", ");
  if (!matches.length) unsupported(`Unresolved member requirement ${names}: no established qualifying member in the current scope`);
  if (matches.length > 1) unsupported(`Ambiguous member requirement ${names}: ${matches.length} qualifying members require further resolution`);
  const queue: SearchNode[] = [{ configuration: start }];
  const seen = new Set([configurationKey(start)]);
  for (let index = 0; index < queue.length; index++) {
    if (queue.length > 4096) unsupported(`Member requirement ${names} exceeds 4096 concrete configurations`);
    const node = queue[index]!;
    const permitted = kernel.permittedMoves(node.configuration);
    const evaluated = evaluateEligibility(permitted, recognizedContext(model, kernel.representation.recognition, node.configuration, permitted, context));
    if (evaluated.diagnostics.length) unsupported(evaluated.diagnostics[0]!.message);
    for (const { candidate } of evaluated.eligible) {
      if (!candidate.resolvable) continue;
      const after = kernel.apply(node.configuration, candidate);
      const current = after.journeys.get(pending.source.id);
      if (current?.vertex !== pending.source.vertex) continue;
      if (sameMember(current.member, matches[0])) return pathTo(node, candidate);
      const key = configurationKey(after);
      if (!seen.has(key)) { seen.add(key); queue.push({ configuration: after, previous: node, candidate }); }
    }
  }
  return unsupported(`Unreachable member requirement ${names}: no authorized movement reaches ${matches[0]!.key}`);
}

/** Work directed by a pending objective, or ordinary candidates after already-met member choices are retained. */
export function memberPlanner(model: UjgModel, kernel: KernelView, requirements: readonly MemberRequirement[], context: ConditionContext) {
  let path: readonly Candidate[] = [];
  return (configuration: Configuration, candidates: readonly Candidate[]): Readonly<{ selected?: Candidate; offered: readonly Candidate[] }> => {
    const current = currentRequirements(model, kernel.representation.recognition, configuration, requirements);
    const pending = current.find((item) => !item.satisfied);
    if (!pending) return { offered: retainingMembers(candidates, current) };
    if (!path.length || !candidates.some((candidate) => candidateKey(candidate) === candidateKey(path[0]!))) path = memberPath(model, kernel, configuration, pending, context);
    const selected = path[0]!;
    path = path.slice(1);
    if (!candidates.some((candidate) => candidateKey(candidate) === candidateKey(selected))) unsupported(`Member requirement ${pending.requirements[0]!.id} is outside the active Scenario scope`);
    return { selected, offered: candidates };
  };
}

function retainingMembers(candidates: readonly Candidate[], current: readonly CurrentRequirement[]): readonly Candidate[] {
  return candidates.filter((candidate) => !current.some((item) => item.source.id === candidate.source && candidate.targetMember
    && candidate.targetMember.collection === item.requirements[0]!.collection && !sameMember(candidate.sourceMember, candidate.targetMember)));
}
