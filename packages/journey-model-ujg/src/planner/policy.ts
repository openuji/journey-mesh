// Occurrence-local branch policy: what each source occurrence does next, given the candidates it offers. It does not
// order work between occurrences; independent occurrences are never competing branches.
import type { Id } from "../model/model.js";
import type { Candidate, CandidateRule } from "../semantics/candidates.js";
import type { OccurrenceId } from "../semantics/configuration.js";

export type LocalPolicy = Readonly<{
  /** Edges a test policy selects where a source offers alternatives. */
  selectedEdges?: ReadonlySet<Id>;
  /** Candidate rules the policy leaves aside; what they exclude is recorded, never counted as covered. */
  excludedRules?: ReadonlySet<CandidateRule>;
}>;

export type LocalDecision =
  | Readonly<{ kind: "selected"; candidate: Candidate; excluded: readonly Candidate[] }>
  | Readonly<{ kind: "quiescent"; excluded: readonly Candidate[] }>
  | Readonly<{ kind: "blocked"; candidates: readonly Candidate[]; reason: string }>
  | Readonly<{ kind: "ambiguous"; candidates: readonly Candidate[] }>;

/** One decision per source occurrence that offers candidates. */
export function localDecisions(candidates: readonly Candidate[], policy: LocalPolicy = {}): ReadonlyMap<OccurrenceId, LocalDecision> {
  const bySource = new Map<OccurrenceId, Candidate[]>();
  for (const candidate of candidates) bySource.set(candidate.source, [...bySource.get(candidate.source) ?? [], candidate]);
  return new Map([...bySource].map(([source, offered]) => [source, decide(offered, policy)]));
}

function decide(offered: readonly Candidate[], policy: LocalPolicy): LocalDecision {
  const required = offered.filter((candidate) => candidate.required);
  if (required.length) return choose(required, policy, []);
  const excluded = offered.filter((candidate) => policy.excludedRules?.has(candidate.rule));
  const options = offered.filter((candidate) => !excluded.includes(candidate));
  if (!options.length) return { kind: "quiescent", excluded };
  return choose(options, policy, excluded);
}

function choose(options: readonly Candidate[], policy: LocalPolicy, excluded: readonly Candidate[]): LocalDecision {
  const chosen = options.filter((candidate) => policy.selectedEdges?.has(candidate.edge));
  const pick = chosen.length ? chosen : options;
  if (pick.length > 1) return { kind: "ambiguous", candidates: pick };
  const [candidate] = pick;
  if (!candidate.supported) return { kind: "blocked", candidates: [candidate], reason: candidate.reason ?? "unsupported movement" };
  return { kind: "selected", candidate, excluded: [...excluded, ...options.filter((item) => item !== candidate)] };
}
