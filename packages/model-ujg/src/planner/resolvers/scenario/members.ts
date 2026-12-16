// What the Scenario resolver makes of member requirements: where its fixture is configured, and which work a met one rules out.
import { unsupported } from "../../../errors.js";
import type { UjgModel } from "../../../model/model.js";
import type { Candidate } from "../../kernel.js";
import { fixtureMembers, type CurrentRequirement, type MemberRequirement } from "../../members.js";

/** Resolver-owned fixture objectives; the host treats the options as opaque structured data. */
export function scenarioMemberOptions(model: UjgModel, { members, ...others }: Readonly<Record<string, unknown>> = {}): readonly MemberRequirement[] {
  for (const key of Object.keys(others)) unsupported(`Resolver scenario has no option ${key}`);
  return fixtureMembers(model, "Resolver scenario members", members);
}

/** Ordinary work once a member is reached: whatever does not take its Journey to another one. */
export const retainingMembers = (candidates: readonly Candidate[], current: readonly CurrentRequirement[]): readonly Candidate[] =>
  candidates.filter(({ source, from, targetMember }) => !current.some((item) => item.source.id === source && targetMember
    && targetMember.collection === item.requirements[0]!.collection && targetMember.key !== from.member));
