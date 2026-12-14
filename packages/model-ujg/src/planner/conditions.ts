// Scenario-scoped Condition premises, context derivation and pure eligibility classification.
// Internal to journey-model-ujg: shared only between the built-in Scenario resolver and Scenario replay.
// Independent of Candidate.supported and Candidate.rule; never exposed through extension or KernelView contracts.
import { snapshot, unsupported } from "../errors.js";
import type { UjgModel } from "../model/model.js";
import type { Id } from "../modules/core.js";
import type { ExperienceStep } from "../model/scenario.js";
import { candidateKey, type Candidate } from "../semantics/candidates.js";
import type { OccurrenceId } from "../semantics/configuration.js";

/** Explicit boolean premises scoped to one exact expanded leaf Step path. */
export type StepConditionAssumption = Readonly<{
  stepPath: readonly Id[];
  conditions: Readonly<Record<Id, boolean>>;
}>;

/** Explicit boolean premises supplementing a Scenario's intended Conditions at compile time. */
export type ConditionAssumptions = Readonly<{
  conditions?: Readonly<Record<Id, boolean>>;
  steps?: readonly StepConditionAssumption[];
}>;

/** Normalized, deeply immutable premises indexed by canonical expanded Step path key. */
export type NormalizedConditionAssumptions = Readonly<{
  conditions: Readonly<Record<Id, boolean>>;
  steps: Readonly<Record<string, Readonly<Record<Id, boolean>>>>;
}>;

/** Effective Scenario circumstances for one expanded Step: intended Conditions plus explicit boolean premises. */
export type ConditionContext = Readonly<{
  intended: readonly Id[];
  assumptions: Readonly<Record<Id, boolean>>;
}>;

export type EligibilityBasis = "unguarded" | "intended" | "assumed-true";

export type EligibleCandidate = Readonly<{
  candidate: Candidate;
  basis: EligibilityBasis;
  resolvedSets: readonly Id[];
}>;

export type ExcludedCandidate = Readonly<{
  candidate: Candidate;
  kind: "assumed-false" | "set-alternative";
  setId?: Id;
  selectedEdge?: Id;
  reason: string;
}>;

export type UnresolvedCandidate = Readonly<{
  candidate: Candidate;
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

export type EligibilityResult = Readonly<{
  eligible: readonly EligibleCandidate[];
  excluded: readonly ExcludedCandidate[];
  unresolved: readonly UnresolvedCandidate[];
  conflicted: readonly Candidate[];
  diagnostics: readonly EligibilityDiagnostic[];
}>;

/** How one evaluated candidate was classified. */
export type CandidateEligibility =
  | Readonly<{ status: "eligible"; basis: EligibilityBasis }>
  | Readonly<{ status: "excluded" | "unresolved"; reason: string }>
  | Readonly<{ status: "conflicted" }>;

export type MatchedAssumptionEntry = Readonly<{
  stepPath?: readonly Id[];
  conditions: Readonly<Record<Id, boolean>>;
}>;

const assumptionKeys = { conditions: true, steps: true } satisfies Record<keyof ConditionAssumptions, true>;
const stepAssumptionKeys = { stepPath: true, conditions: true } satisfies Record<keyof StepConditionAssumption, true>;

const compareCodeUnit = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

/** Strict absolute IRI check: rejects relative references, whitespace and prototype keys. */
export function isAbsoluteIri(value: unknown): value is Id {
  return typeof value === "string" && value.length > 0 && !/\s/.test(value) && URL.canParse(value);
}

/** Unambiguous canonical key for an expanded Step path. */
export const scenarioPathKey = (path: readonly Id[]): string => JSON.stringify(path);

/** Empty Scenario Condition context for unconditioned walks and unit callers. */
export const emptyConditionContext: ConditionContext = snapshot({ intended: [], assumptions: {} });

/** Sorted `<condition>=<true|false>` provenance strings for explicit premises. */
export function formatPremises(assumptions: Readonly<Record<Id, boolean>>): readonly string[] {
  return Object.freeze(Object.keys(assumptions).sort(compareCodeUnit).map((id) => `${id}=${String(assumptions[id])}`));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertAllowedKeys(value: Record<string, unknown>, allowed: object, label: string): void {
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(allowed, key)) unsupported(`${label} has unknown property ${key}`);
  }
}

function sortRecord<T>(entries: Iterable<readonly [string, T]>): Readonly<Record<string, T>> {
  return Object.fromEntries([...entries].sort(([left], [right]) => compareCodeUnit(left, right)));
}

/** Reports an invalid premise; the plugin's configuration edge passes one that throws a plain `Error`. */
export type ParseFailure = (message: string) => never;

/** A nonempty map of absolute Condition IRIs to strict booleans, sorted by IRI. Says nothing about the model. */
export function parseConditionMap(raw: unknown, label: string, fail: ParseFailure = unsupported): Readonly<Record<Id, boolean>> {
  if (!isPlainObject(raw)) fail(`${label} must be an object`);
  const keys = Object.keys(raw);
  if (!keys.length) fail(`${label} must not be empty`);
  for (const key of keys) {
    if (!isAbsoluteIri(key)) fail(`${label}: Condition ${JSON.stringify(key)} must be an absolute IRI`);
    if (typeof raw[key] !== "boolean") fail(`${label}.${key} must be a strict boolean`);
  }
  return sortRecord(Object.entries(raw as Record<Id, boolean>));
}

/** A nonempty expanded Step path of absolute Step IRIs. Says nothing about the selected Scenario. */
export function parseStepPath(raw: unknown, label: string, fail: ParseFailure = unsupported): readonly Id[] {
  if (!Array.isArray(raw) || !raw.length) fail(`${label} must be a nonempty array of absolute Step IRIs`);
  for (const item of raw as unknown[]) {
    if (!isAbsoluteIri(item)) fail(`${label}: Step ${JSON.stringify(item)} must be an absolute IRI`);
  }
  return raw as readonly Id[];
}

/** Parsed premises whose every Condition the model declares. */
function knownConditions(model: UjgModel, raw: unknown, label: string): Map<Id, boolean> {
  const parsed = parseConditionMap(raw, label);
  for (const id of Object.keys(parsed)) {
    if (!model.condition.conditions.has(id)) unsupported(`${label}: unknown Condition ${id}`);
  }
  return new Map(Object.entries(parsed));
}

function mergeConditionMap(target: Map<Id, boolean>, additions: ReadonlyMap<Id, boolean>, label: string): void {
  for (const [id, value] of additions) {
    if (target.has(id) && target.get(id) !== value) {
      unsupported(`${label}: conflicting boolean assumptions for Condition ${id} (${String(target.get(id))} vs ${String(value)})`);
    }
    target.set(id, value);
  }
}

/** Merge matched plugin assumption entries, already parsed by the plugin, without override; case-wide contradictions fail immediately. */
export function mergeConditionAssumptions(entries: readonly MatchedAssumptionEntry[]): ConditionAssumptions {
  const caseWide = new Map<Id, boolean>();
  const steps: StepConditionAssumption[] = [];
  for (const entry of entries) {
    const map = new Map(Object.entries(entry.conditions));
    if (entry.stepPath === undefined) mergeConditionMap(caseWide, map, "conditionAssumptions");
    else steps.push({ stepPath: entry.stepPath, conditions: sortRecord(map) });
  }
  return {
    ...(caseWide.size ? { conditions: sortRecord(caseWide) } : {}),
    ...(steps.length ? { steps } : {})
  };
}

function normalizeStepAssumption(
  raw: unknown,
  index: number,
  model: UjgModel,
  expandedPaths: ReadonlySet<string>,
  caseWide: ReadonlyMap<Id, boolean>,
  stepMaps: Map<string, Map<Id, boolean>>
): void {
  const label = `conditionAssumptions.steps[${index}]`;
  if (!isPlainObject(raw)) unsupported(`${label} must be an object`);
  assertAllowedKeys(raw, stepAssumptionKeys, label);
  const stepPath = parseStepPath(raw.stepPath, `${label}.stepPath`);
  const pathKey = scenarioPathKey(stepPath);
  if (!expandedPaths.has(pathKey)) {
    unsupported(`${label}.stepPath (${stepPath.join(" > ")}) is not an expanded Step of the selected Scenario`);
  }
  const parsed = knownConditions(model, raw.conditions, `${label}.conditions`);
  for (const [id, value] of parsed) {
    if (caseWide.has(id) && caseWide.get(id) !== value) {
      unsupported(`Conflicting assumptions for Condition ${id} on ${stepPath.join(" > ")}: case-wide ${String(caseWide.get(id))} vs Step ${String(value)}`);
    }
  }
  const existing = stepMaps.get(pathKey) ?? new Map<Id, boolean>();
  mergeConditionMap(existing, parsed, `${label} (${stepPath.join(" > ")})`);
  stepMaps.set(pathKey, existing);
}

/** Validate and normalize Scenario Condition assumptions against the model and selected Scenario expansion. */
export function normalizeConditionAssumptions(
  model: UjgModel,
  steps: readonly ExperienceStep[],
  raw: unknown
): NormalizedConditionAssumptions {
  if (!isPlainObject(raw)) unsupported("conditionAssumptions must be an object");
  assertAllowedKeys(raw, assumptionKeys, "conditionAssumptions");
  if (raw.conditions === undefined && raw.steps === undefined) {
    unsupported("conditionAssumptions must declare conditions or steps");
  }
  const caseWide = raw.conditions === undefined
    ? new Map<Id, boolean>()
    : knownConditions(model, raw.conditions, "conditionAssumptions.conditions");
  const expandedPaths = new Set(steps.map((step) => scenarioPathKey(step.scenarioPath)));
  const stepMaps = new Map<string, Map<Id, boolean>>();
  if (raw.steps !== undefined) {
    if (!Array.isArray(raw.steps) || !raw.steps.length) unsupported("conditionAssumptions.steps must be a nonempty array");
    for (let index = 0; index < raw.steps.length; index++) {
      normalizeStepAssumption(raw.steps[index], index, model, expandedPaths, caseWide, stepMaps);
    }
  }
  return snapshot({
    conditions: sortRecord(caseWide),
    steps: sortRecord([...stepMaps].map(([key, map]) => [key, sortRecord(map)] as const))
  });
}

/** Derive the immutable ConditionContext for one expanded Step and validate intended-vs-false conflicts. */
export function conditionContextFor(step: ExperienceStep, assumptions?: NormalizedConditionAssumptions): ConditionContext {
  const merged = new Map<Id, boolean>();
  if (assumptions) {
    for (const [id, value] of Object.entries(assumptions.conditions)) merged.set(id, value);
    const pathKey = scenarioPathKey(step.scenarioPath);
    if (Object.hasOwn(assumptions.steps, pathKey)) {
      const stepMap = new Map(Object.entries(assumptions.steps[pathKey]!));
      mergeConditionMap(merged, stepMap, step.scenarioPath.join(" > "));
    }
  }
  for (const id of step.effectiveConditions) {
    if (merged.get(id) === false) {
      unsupported(`${step.scenarioPath.join(" > ")}: Condition ${id} is both intended by the Step and explicitly assumed false`);
    }
  }
  return snapshot({
    intended: [...step.effectiveConditions].sort(compareCodeUnit),
    assumptions: sortRecord(merged)
  });
}

type GuardPolarity =
  | Readonly<{ kind: "unguarded" }>
  | Readonly<{ kind: "positive"; basis: "intended" | "assumed-true"; intended: boolean }>
  | Readonly<{ kind: "negative" }>
  | Readonly<{ kind: "unknown" }>
  | Readonly<{ kind: "conflict" }>;

type SetGroup = Readonly<{ key: string; sourceVertex: OccurrenceId; setId: Id; members: Candidate[] }>;
type SetStatus =
  | Readonly<{ status: "selected"; winner: Candidate }>
  | Readonly<{ status: "all-false" | "unresolved" | "conflicted" }>;

const setGroupKey = (sourceVertex: OccurrenceId, setId: Id) => `${sourceVertex}\u0000${setId}`;

function polarityOf(candidate: Candidate, intendedSet: ReadonlySet<Id>, assumptions: Readonly<Record<Id, boolean>>): GuardPolarity {
  if (candidate.guard === undefined) return { kind: "unguarded" };
  const isIntended = intendedSet.has(candidate.guard);
  const assumed = Object.hasOwn(assumptions, candidate.guard) ? assumptions[candidate.guard] : undefined;
  if (isIntended && assumed === false) return { kind: "conflict" };
  if (isIntended) return { kind: "positive", basis: "intended", intended: true };
  if (assumed === true) return { kind: "positive", basis: "assumed-true", intended: false };
  if (assumed === false) return { kind: "negative" };
  return { kind: "unknown" };
}

function groupConditionSets(permitted: readonly Candidate[]): readonly SetGroup[] {
  const groups = new Map<string, SetGroup>();
  for (const candidate of permitted) {
    const sets = [...candidate.conditionSets].sort(compareCodeUnit);
    for (const setId of sets) {
      const key = setGroupKey(candidate.sourceVertex, setId);
      const existing = groups.get(key);
      if (existing) existing.members.push(candidate);
      else groups.set(key, { key, sourceVertex: candidate.sourceVertex, setId, members: [candidate] });
    }
  }
  return [...groups.values()];
}

function evaluateSetGroup(
  group: SetGroup,
  polarities: ReadonlyMap<string, GuardPolarity>
): Readonly<{ status: SetStatus; diagnostic?: EligibilityDiagnostic }> {
  const source = group.members[0]!.source;
  const memberPolarity = (item: Candidate) => polarities.get(candidateKey(item))!;
  if (group.members.some((item) => memberPolarity(item).kind === "conflict")) return { status: { status: "conflicted" } };
  const positive = group.members.filter((item) => memberPolarity(item).kind === "positive");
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

function winningSetFor(candidate: Candidate, statuses: ReadonlyMap<string, SetStatus>): Readonly<{ setId: Id; winner: Candidate }> | undefined {
  for (const setId of [...candidate.conditionSets].sort(compareCodeUnit)) {
    const status = statuses.get(setGroupKey(candidate.sourceVertex, setId));
    if (status?.status === "selected") return { setId, winner: status.winner };
  }
  return undefined;
}

function classifySingle(
  candidate: Candidate,
  polarity: GuardPolarity,
  tainted: ReadonlySet<string>,
  statuses: ReadonlyMap<string, SetStatus>,
  out: { eligible: EligibleCandidate[]; excluded: ExcludedCandidate[]; unresolved: UnresolvedCandidate[]; conflicted: Candidate[]; diagnostics: EligibilityDiagnostic[] }
): void {
  if (polarity.kind === "conflict") {
    out.conflicted.push(candidate);
    out.diagnostics.push(Object.freeze({
      kind: "intended-false-conflict", source: candidate.source, sourceVertex: candidate.sourceVertex, edges: [candidate.edge],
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
      candidate, kind: "assumed-false", reason: `guard ${candidate.guard} assumed false`
    }));
    return;
  }
  if (polarity.kind === "positive") {
    if (tainted.has(candidateKey(candidate))) { out.conflicted.push(candidate); return; }
    out.eligible.push(Object.freeze({
      candidate, basis: polarity.basis, resolvedSets: Object.freeze([...candidate.conditionSets].sort(compareCodeUnit))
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
      kind: "unresolved-required", source: candidate.source, sourceVertex: candidate.sourceVertex, edges: [candidate.edge],
      message: `Unresolved required transition ${candidate.edge}: ${reason}`
    }));
  }
}

/** Several eligible required continuations at one source: none of them can be taken. */
function ambiguousRequired(eligible: readonly EligibleCandidate[]): EligibilityDiagnostic[] {
  const bySource = new Map<OccurrenceId, Candidate[]>();
  for (const { candidate } of eligible) {
    if (candidate.required) bySource.set(candidate.source, [...bySource.get(candidate.source) ?? [], candidate]);
  }
  return [...bySource.values()].filter((group) => group.length > 1).map((group) => {
    const edges = group.map((item) => item.edge);
    return Object.freeze({
      kind: "ambiguous-required", source: group[0]!.source, sourceVertex: group[0]!.sourceVertex, edges,
      message: `ambiguous eligible required exit continuation: ${edges.join(", ")}`
    });
  });
}

/**
 * Pure Scenario eligibility classifier over structurally permitted candidates (whole source-vertex groups).
 * Independent of `candidate.supported` and `candidate.rule`.
 */
export function evaluateEligibility(permitted: readonly Candidate[], context: ConditionContext): EligibilityResult {
  const intendedSet = new Set(context.intended);
  const polarities = new Map<string, GuardPolarity>();
  const offeredGuards = new Set<Id>();
  for (const candidate of permitted) {
    polarities.set(candidateKey(candidate), polarityOf(candidate, intendedSet, context.assumptions));
    if (candidate.guard !== undefined) offeredGuards.add(candidate.guard);
  }
  const out = {
    eligible: [] as EligibleCandidate[],
    excluded: [] as ExcludedCandidate[],
    unresolved: [] as UnresolvedCandidate[],
    conflicted: [] as Candidate[],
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

/** The class one candidate fell in, or undefined when it was not evaluated; the classes never share a candidate. */
export function eligibilityOf(result: EligibilityResult, candidate: Candidate): CandidateEligibility | undefined {
  const key = candidateKey(candidate);
  const matches = (item: Candidate) => candidateKey(item) === key;
  const eligible = result.eligible.find((item) => matches(item.candidate));
  if (eligible) return { status: "eligible", basis: eligible.basis };
  const excluded = result.excluded.find((item) => matches(item.candidate));
  if (excluded) return { status: "excluded", reason: excluded.reason };
  const unresolved = result.unresolved.find((item) => matches(item.candidate));
  if (unresolved) return { status: "unresolved", reason: unresolved.reason };
  return result.conflicted.some(matches) ? { status: "conflicted" } : undefined;
}
