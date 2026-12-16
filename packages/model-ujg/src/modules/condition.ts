// The Condition domain: named circumstances, the transitions they guard, and which offered movements are eligible under
// them. Eligibility is judged over candidates the Graph permits; it neither grants nor denies that permission.
import { snapshot } from "../errors.js";
import { candidateKey, type GraphCandidate } from "../graph/candidates.js";
import type { OccurrenceId } from "../graph/configuration.js";
import type { Id, Ids, Labeled, Table } from "./core.js";

export type ModelConditionSet = Labeled & Readonly<{ transitions: Ids }>;

export type ConditionModel = Readonly<{
  conditions: Table<Labeled>;
  conditionSets: Table<ModelConditionSet>;
  /** The Condition that guards each guarded transition. */
  guards: Table<Id>;
}>;

/** A Graph candidate with the Condition that guards its edge and the ConditionalTransitionSets the edge belongs to. */
export type GuardedCandidate = GraphCandidate & Readonly<{ guard?: Id; conditionSets: Ids }>;

export function guarded(model: ConditionModel, candidate: GraphCandidate): GuardedCandidate {
  const guard = model.guards.get(candidate.edge);
  const sets = [...model.conditionSets.values()].filter((set) => set.transitions.includes(candidate.edge)).map((set) => set.id);
  return { ...candidate, ...(guard === undefined ? {} : { guard }), conditionSets: Object.freeze(sets.sort()) };
}

/** The circumstances movement is judged under: intended Conditions plus explicit boolean premises. */
export type ConditionContext = Readonly<{
  intended: readonly Id[];
  assumptions: Readonly<Record<Id, boolean>>;
  /** Established domain evidence per offering stay, independent of intended circumstances. */
  evidence?: ReadonlyMap<OccurrenceId, Readonly<Record<Id, boolean>>>;
}>;

export type EligibilityBasis = "unguarded" | "intended" | "assumed-true" | "observed";

export type EligibleCandidate<C extends GuardedCandidate = GuardedCandidate> = Readonly<{
  candidate: C;
  basis: EligibilityBasis;
  resolvedSets: readonly Id[];
}>;

export type ExcludedCandidate<C extends GuardedCandidate = GuardedCandidate> = Readonly<{
  candidate: C;
  kind: "assumed-false" | "observed-false" | "set-alternative";
  setId?: Id;
  selectedEdge?: Id;
  reason: string;
}>;

export type UnresolvedCandidate<C extends GuardedCandidate = GuardedCandidate> = Readonly<{
  candidate: C;
  reason: string;
}>;

export type EligibilityDiagnostic = Readonly<{
  kind: "intended-false-conflict" | "multiple-intended" | "competing-positive" | "all-false-required-set" | "unresolved-required" | "ambiguous-required";
  source?: OccurrenceId;
  sourceVertex?: OccurrenceId;
  setId?: Id;
  edges: readonly Id[];
  message: string;
}>;

export type EligibilityResult<C extends GuardedCandidate = GuardedCandidate> = Readonly<{
  eligible: readonly EligibleCandidate<C>[];
  excluded: readonly ExcludedCandidate<C>[];
  unresolved: readonly UnresolvedCandidate<C>[];
  conflicted: readonly C[];
  diagnostics: readonly EligibilityDiagnostic[];
}>;

/** How one evaluated candidate was classified. */
export type CandidateEligibility =
  | Readonly<{ status: "eligible"; basis: EligibilityBasis }>
  | Readonly<{ status: "excluded" | "unresolved"; reason: string }>
  | Readonly<{ status: "conflicted" }>;

/** Circumstances that intend and assume nothing. */
export const emptyConditionContext: ConditionContext = snapshot({ intended: [], assumptions: {} });

type GuardPolarity =
  | Readonly<{ kind: "unguarded" }>
  | Readonly<{ kind: "positive"; basis: "intended" | "assumed-true" | "observed"; intended: boolean }>
  | Readonly<{ kind: "negative"; basis: "assumed-false" | "observed-false" }>
  | Readonly<{ kind: "unknown" }>
  | Readonly<{ kind: "conflict" }>;

type SetGroup = Readonly<{ key: string; sourceVertex: OccurrenceId; setId: Id; members: GuardedCandidate[] }>;
type SetStatus =
  | Readonly<{ status: "selected"; winner: GuardedCandidate }>
  | Readonly<{ status: "all-false" | "unresolved" | "conflicted" }>;

const setGroupKey = (sourceVertex: OccurrenceId, setId: Id) => `${sourceVertex}\u0000${setId}`;

function polarityOf(candidate: GuardedCandidate, intendedSet: ReadonlySet<Id>, assumptions: Readonly<Record<Id, boolean>>, evidence?: Readonly<Record<Id, boolean>>): GuardPolarity {
  if (candidate.guard === undefined) return { kind: "unguarded" };
  const established = evidence?.[candidate.guard];
  if (established === false) return { kind: "negative", basis: "observed-false" };
  if (established === true) return { kind: "positive", basis: "observed", intended: false };
  const isIntended = intendedSet.has(candidate.guard);
  const assumed = Object.hasOwn(assumptions, candidate.guard) ? assumptions[candidate.guard] : undefined;
  if (isIntended && assumed === false) return { kind: "conflict" };
  if (isIntended) return { kind: "positive", basis: "intended", intended: true };
  if (assumed === true) return { kind: "positive", basis: "assumed-true", intended: false };
  if (assumed === false) return { kind: "negative", basis: "assumed-false" };
  return { kind: "unknown" };
}

function groupConditionSets(permitted: readonly GuardedCandidate[]): readonly SetGroup[] {
  const groups = new Map<string, SetGroup>();
  for (const candidate of permitted) {
    const sets = [...candidate.conditionSets].sort();
    for (const setId of sets) {
      const key = setGroupKey(candidate.from.vertexOccurrence, setId);
      const existing = groups.get(key);
      if (existing) existing.members.push(candidate);
      else groups.set(key, { key, sourceVertex: candidate.from.vertexOccurrence, setId, members: [candidate] });
    }
  }
  return [...groups.values()];
}

function evaluateSetGroup(
  group: SetGroup,
  polarities: ReadonlyMap<string, GuardPolarity>
): Readonly<{ status: SetStatus; diagnostic?: EligibilityDiagnostic }> {
  const source = group.members[0]!.source;
  const memberPolarity = (item: GuardedCandidate) => polarities.get(candidateKey(item))!;
  if (group.members.some((item) => memberPolarity(item).kind === "conflict")) return { status: { status: "conflicted" } };
  const distinct = [...new Map(group.members.map((item) => [item.edge, item])).values()];
  const positive = distinct.filter((item) => memberPolarity(item).kind === "positive");
  const intended = positive.filter((item) => {
    const polarity = memberPolarity(item);
    return polarity.kind === "positive" && polarity.intended;
  });
  if (intended.length > 1) {
    const edges = intended.map((item) => item.edge);
    return {
      status: { status: "conflicted" },
      diagnostic: Object.freeze({
        kind: "multiple-intended", source, sourceVertex: group.sourceVertex, setId: group.setId, edges,
        message: `Condition set ${group.setId} has multiple intended transitions: ${edges.join(", ")}`
      })
    };
  }
  if (positive.length > 1) {
    const edges = positive.map((item) => item.edge);
    return {
      status: { status: "conflicted" },
      diagnostic: Object.freeze({
        kind: "competing-positive", source, sourceVertex: group.sourceVertex, setId: group.setId, edges,
        message: `Condition set ${group.setId} has competing expected-true transitions: ${edges.join(", ")}`
      })
    };
  }
  if (positive.length === 1) return { status: { status: "selected", winner: positive[0]! } };
  const allNegative = group.members.every((item) => memberPolarity(item).kind === "negative");
  if (!allNegative) return { status: { status: "unresolved" } };
  if (group.members.some((item) => item.required)) {
    const edges = group.members.map((item) => item.edge);
    return {
      status: { status: "conflicted" },
      diagnostic: Object.freeze({
        kind: "all-false-required-set", source, sourceVertex: group.sourceVertex, setId: group.setId, edges,
        message: `Required condition set ${group.setId} has no eligible transition: all guards assumed false (${edges.join(", ")})`
      })
    };
  }
  return { status: { status: "all-false" } };
}

/** Propagate conflict taint so a candidate in a conflicted set never wins another set it belongs to. */
function propagateSetTaint(
  groups: readonly SetGroup[],
  statuses: Map<string, SetStatus>
): ReadonlySet<string> {
  const tainted = new Set<string>();
  for (const group of groups) {
    if (statuses.get(group.key)?.status !== "conflicted") continue;
    for (const member of group.members) tainted.add(candidateKey(member));
  }
  for (const group of groups) {
    const current = statuses.get(group.key);
    if (current?.status === "selected" && tainted.has(candidateKey(current.winner))) {
      statuses.set(group.key, { status: "conflicted" });
    }
  }
  return tainted;
}

function winningSetFor(candidate: GuardedCandidate, statuses: ReadonlyMap<string, SetStatus>): Readonly<{ setId: Id; winner: GuardedCandidate }> | undefined {
  for (const setId of [...candidate.conditionSets].sort()) {
    const status = statuses.get(setGroupKey(candidate.from.vertexOccurrence, setId));
    if (status?.status === "selected") return { setId, winner: status.winner };
  }
  return undefined;
}

function classifySingle<C extends GuardedCandidate>(
  candidate: C,
  polarity: GuardPolarity,
  tainted: ReadonlySet<string>,
  statuses: ReadonlyMap<string, SetStatus>,
  out: { eligible: EligibleCandidate<C>[]; excluded: ExcludedCandidate<C>[]; unresolved: UnresolvedCandidate<C>[]; conflicted: C[]; diagnostics: EligibilityDiagnostic[] }
): void {
  if (polarity.kind === "conflict") {
    out.conflicted.push(candidate);
    out.diagnostics.push(Object.freeze({
      kind: "intended-false-conflict", source: candidate.source, sourceVertex: candidate.from.vertexOccurrence, edges: [candidate.edge],
      message: `Condition ${candidate.guard} on ${candidate.edge} is both intended and explicitly assumed false`
    }));
    return;
  }
  if (polarity.kind === "unguarded") {
    out.eligible.push(Object.freeze({ candidate, basis: "unguarded", resolvedSets: Object.freeze([]) }));
    return;
  }
  if (polarity.kind === "negative") {
    out.excluded.push(Object.freeze({
      candidate, kind: polarity.basis, reason: `guard ${candidate.guard} ${polarity.basis === "observed-false" ? "recognized as false" : "assumed false"}`
    }));
    return;
  }
  if (polarity.kind === "positive") {
    if (tainted.has(candidateKey(candidate))) { out.conflicted.push(candidate); return; }
    out.eligible.push(Object.freeze({
      candidate, basis: polarity.basis, resolvedSets: Object.freeze([...candidate.conditionSets].sort())
    }));
    return;
  }
  const winner = winningSetFor(candidate, statuses);
  if (winner) {
    out.excluded.push(Object.freeze({
      candidate, kind: "set-alternative", setId: winner.setId, selectedEdge: winner.winner.edge,
      reason: `set ${winner.setId} selected ${winner.winner.edge}`
    }));
    return;
  }
  const reason = `unresolved guard ${candidate.guard}`;
  out.unresolved.push(Object.freeze({ candidate, reason }));
  if (candidate.required) {
    out.diagnostics.push(Object.freeze({
      kind: "unresolved-required", source: candidate.source, sourceVertex: candidate.from.vertexOccurrence, edges: [candidate.edge],
      message: `Unresolved required transition ${candidate.edge}: ${reason}`
    }));
  }
}

/** Several eligible required continuations at one source: none of them can be taken. */
function ambiguousRequired(eligible: readonly EligibleCandidate[]): EligibilityDiagnostic[] {
  const bySource = new Map<OccurrenceId, GuardedCandidate[]>();
  for (const { candidate } of eligible) {
    if (candidate.required) bySource.set(candidate.source, [...bySource.get(candidate.source) ?? [], candidate]);
  }
  return [...bySource.values()].map((group) => [...new Map(group.map((item) => [item.edge, item])).values()]).filter((group) => group.length > 1).map((group) => {
    const edges = group.map((item) => item.edge);
    return Object.freeze({
      kind: "ambiguous-required", source: group[0]!.source, sourceVertex: group[0]!.from.vertexOccurrence, edges,
      message: `ambiguous eligible required exit continuation: ${edges.join(", ")}`
    });
  });
}

/**
 * Classifies structurally permitted candidates, whole source-vertex groups at a time, by their guards and sets alone:
 * whatever else the caller's candidates say about them plays no part.
 */
export function evaluateEligibility<C extends GuardedCandidate>(permitted: readonly C[], context: ConditionContext): EligibilityResult<C> {
  const intendedSet = new Set(context.intended);
  const polarities = new Map<string, GuardPolarity>();
  const offeredGuards = new Set<Id>();
  for (const candidate of permitted) {
    polarities.set(candidateKey(candidate), polarityOf(candidate, intendedSet, context.assumptions, context.evidence?.get(candidate.from.vertexOccurrence)));
    if (candidate.guard !== undefined) offeredGuards.add(candidate.guard);
  }
  const out = {
    eligible: [] as EligibleCandidate<C>[],
    excluded: [] as ExcludedCandidate<C>[],
    unresolved: [] as UnresolvedCandidate<C>[],
    conflicted: [] as C[],
    diagnostics: [] as EligibilityDiagnostic[]
  };
  for (const id of context.intended) {
    if (Object.hasOwn(context.assumptions, id) && context.assumptions[id] === false && !offeredGuards.has(id)) {
      out.diagnostics.push(Object.freeze({
        kind: "intended-false-conflict", edges: Object.freeze([]),
        message: `Condition ${id} is both intended and explicitly assumed false`
      }));
    }
  }
  const groups = groupConditionSets(permitted);
  const statuses = new Map<string, SetStatus>();
  for (const group of groups) {
    const evaluated = evaluateSetGroup(group, polarities);
    statuses.set(group.key, evaluated.status);
    if (evaluated.diagnostic) out.diagnostics.push(evaluated.diagnostic);
  }
  const tainted = propagateSetTaint(groups, statuses);
  for (const candidate of permitted) {
    classifySingle(candidate, polarities.get(candidateKey(candidate))!, tainted, statuses, out);
  }
  out.diagnostics.push(...ambiguousRequired(out.eligible));
  return Object.freeze({
    eligible: Object.freeze(out.eligible),
    excluded: Object.freeze(out.excluded),
    unresolved: Object.freeze(out.unresolved),
    conflicted: Object.freeze(out.conflicted),
    diagnostics: Object.freeze(out.diagnostics)
  });
}

/** What makes candidates alternatives of each other: a ConditionalTransitionSet of one stay, or being required at one source. */
const alternativesOf = ({ from, source, required, conditionSets }: GuardedCandidate): readonly string[] => [
  ...conditionSets.map((setId) => setGroupKey(from.vertexOccurrence, setId)),
  ...(required ? [source] : [])
];

/** `chosen`, with every evaluated candidate that is an alternative of one of them, directly or through another one. */
function closureOf(evaluated: readonly GuardedCandidate[], chosen: readonly GuardedCandidate[]): readonly GuardedCandidate[] {
  const closure = new Map(chosen.map((item) => [candidateKey(item), item]));
  const alternatives = new Set(chosen.flatMap(alternativesOf));
  for (let size = -1; size !== closure.size;) {
    size = closure.size;
    for (const item of evaluated.filter((candidate) => alternativesOf(candidate).some((key) => alternatives.has(key)))) {
      closure.set(candidateKey(item), item);
      for (const key of alternativesOf(item)) alternatives.add(key);
    }
  }
  return [...closure.values()];
}

/**
 * The diagnostics that bear on taking one of `chosen`: those of its alternatives among the `evaluated` candidates, and
 * those of circumstances that contradict themselves whatever is offered. A conflict among other transitions is theirs.
 */
export function diagnosticsAffecting(result: EligibilityResult, evaluated: readonly GuardedCandidate[], chosen: readonly GuardedCandidate[]): readonly EligibilityDiagnostic[] {
  const closure = closureOf(evaluated, chosen);
  return result.diagnostics.filter(({ edges, sourceVertex }) =>
    !edges.length || closure.some((item) => item.from.vertexOccurrence === sourceVertex && edges.includes(item.edge)));
}

/** The class one candidate fell in, or undefined when it was not evaluated; the classes never share a candidate. */
export function eligibilityOf(result: EligibilityResult, candidate: GuardedCandidate): CandidateEligibility | undefined {
  const key = candidateKey(candidate);
  const matches = (item: GuardedCandidate) => candidateKey(item) === key;
  const eligible = result.eligible.find((item) => matches(item.candidate));
  if (eligible) return { status: "eligible", basis: eligible.basis };
  const excluded = result.excluded.find((item) => matches(item.candidate));
  if (excluded) return { status: "excluded", reason: excluded.reason };
  const unresolved = result.unresolved.find((item) => matches(item.candidate));
  if (unresolved) return { status: "unresolved", reason: unresolved.reason };
  return result.conflicted.some(matches) ? { status: "conflicted" } : undefined;
}
