// Minimal experimental intent-driven resolver over the unchanged `KernelView`, `modules/*`,
// `planner/*` helpers, and independent `replay()`. No scheduling policy, no occurrence-once
// tracking, no candidate backend abstraction, and no generalized path-search machinery.
//
// Three distinct caller-input levels are kept visible:
//   1. Explicit transition selection (`action` matching `transition`, optional `direction`/`target`).
//   2. Intentional action selection (`action` matching `command`, optional `journey`/`state`/`effect`).
//   3. Member navigation within an active `StateCollection` (`member`, reusing `memberPath`).
// A separate, tiny bounded BFS probe (`findUniquePath`) tests higher-level objective reachability
// strictly as an investigative probe for Case J; it is not part of `resolve()`.
import { UjgCompileError } from "../../src/errors.js";
import { candidateKey, candidateRef } from "../../src/graph/candidates.js";
import { ancestry, compositeOccurrences, withinScope, type Configuration, type OccurrenceId } from "../../src/graph/configuration.js";
import type { Direction } from "../../src/graph/edges.js";
import { configurationKey } from "../../src/graph/identity.js";
import { collectionOf, holdersOf } from "../../src/graph/model.js";
import { scopeOf } from "../../src/graph/position.js";
import { maxDepth, type OpenRef } from "../../src/graph/scope.js";
import type { UjgModel } from "../../src/model/model.js";
import { eligibilityOf, emptyConditionContext, evaluateEligibility, type ConditionContext } from "../../src/modules/condition.js";
import type { Id } from "../../src/modules/core.js";
import { qualifyingMembers } from "../../src/modules/observability.js";
import { stepCandidates, stepProvenance, stepRequirements, subjectAfter, subjectArrivals, type ScenarioAuthority } from "../../src/planner/authority.js";
import { conditionContextFor } from "../../src/planner/conditions.js";
import { movementFrontier, type Frontier } from "../../src/planner/frontier.js";
import type { Candidate, CompletionBlocker, KernelView } from "../../src/planner/kernel.js";
import { currentRequirements, memberPath, qualifyingDestinations, type MemberRequirement } from "../../src/planner/members.js";
import { recognizedContext } from "../../src/planner/recognition.js";
import { sessionId, type PathProposal, type ProposedStep, type SessionKey } from "../../src/planner/resolver.js";
import type { SearchLimits } from "../../src/planner/search.js";
import { assignmentFor } from "../../src/surface/assignment.js";

/** Minimal experimental selector using existing UJG IRIs only. */
export type ActionMatch = Readonly<{
  command?: Id;
  transition?: Id;
  journey?: Id;
  state?: Id;
  target?: Id;
  direction?: Direction;
  effect?: Id;
}>;

/** Single-step selection supplied by the caller (no general-purpose intention language). */
export type Selection =
  /** End/observe with zero optional user actions. */
  | Readonly<{ kind: "observe" }>
  /** Take one currently offered, permitted, eligible movement matching `match`. */
  | Readonly<{ kind: "action"; match: ActionMatch }>
  /** Advance one step toward the unique qualifying member of a current StateCollection via existing `memberPath`. */
  | Readonly<{ kind: "member" }>;

export type ResolveOptions = Readonly<{
  kernel: KernelView;
  /** Optional active scope occurrence; optional candidates are filtered with `stepCandidates`. */
  subject?: OccurrenceId;
  context?: ConditionContext;
  requirements?: readonly MemberRequirement[];
  limits?: SearchLimits;
}>;

export type InvalidCode =
  | "not-offered"
  | "held"
  | "excluded"
  | "unresolved-guard"
  | "condition-conflict"
  | "unresolvable"
  | "member-unresolved"
  | "limit-exceeded";

/**
 * Five conceptual outcomes from `spike.md` §7.
 * - `progressed` separates semantic resolvability from execution support: a candidate with
 *   `resolvable === true` and `supported === false` progresses semantically and surfaces `executionProblem`.
 * - `fulfilled` means selection fulfillment only — not observation, evaluation, or lifecycle completion.
 */
export type ResolutionOutcome =
  | Readonly<{
      kind: "progressed";
      role: "required" | "intentional";
      candidate: Candidate;
      after: Configuration;
      achieved: boolean;
      executionProblem?: string;
    }>
  | Readonly<{ kind: "missing"; frontier: Frontier }>
  | Readonly<{ kind: "ambiguous"; reason: string; candidates: readonly Candidate[] }>
  | Readonly<{ kind: "invalid"; code: InvalidCode; reason: string }>
  | Readonly<{ kind: "fulfilled"; configuration: Configuration; lifecycleBlocker?: CompletionBlocker }>;

const defaultLimits: SearchLimits = Object.freeze({ maxDepth: 64, maxConfigurations: 1024 });
export const defaultMaxMoves = 256;

const locatorsOf = (model: UjgModel, collection: Id, requirements: readonly MemberRequirement[]): readonly Id[] => [...new Set([
  ...requirements.filter((item) => item.collection === collection).flatMap((item) => item.locators),
  ...[...model.observability.observableConditions.values()].filter((item) => item.collection === collection).flatMap((item) => item.locators)
])];

const matchesAction = (model: UjgModel, configuration: Configuration, candidate: Candidate, match: ActionMatch): boolean => {
  const source = configuration.journeys.get(candidate.source);
  if (match.command !== undefined && candidate.command !== match.command) return false;
  if (match.transition !== undefined && candidate.edge !== match.transition) return false;
  if (match.journey !== undefined && source?.journey !== match.journey) return false;
  if (match.state !== undefined && source?.vertex !== match.state) return false;
  if (match.target !== undefined && candidate.target !== match.target) return false;
  if (match.direction !== undefined && candidate.direction !== match.direction) return false;
  if (match.effect !== undefined && model.effect.transitionEffects.get(candidate.edge) !== match.effect) return false;
  return true;
};

/** Close `seed` under `ConditionalTransitionSet` membership per source vertex so mutual exclusion and taint stay intact. */
function conditionSetClosure(seed: readonly Candidate[], pool: readonly Candidate[]): readonly Candidate[] {
  const included = new Map(seed.map((item) => [candidateKey(item), item]));
  const sets = new Set<string>();
  const addSets = (candidate: Candidate) => {
    for (const setId of candidate.conditionSets) sets.add(`${candidate.from.vertexOccurrence}\u0000${setId}`);
  };
  for (const item of seed) addSets(item);
  let grew = true;
  while (grew) {
    grew = false;
    for (const candidate of pool) {
      const key = candidateKey(candidate);
      if (included.has(key)) continue;
      if (candidate.conditionSets.some((setId) => sets.has(`${candidate.from.vertexOccurrence}\u0000${setId}`))) {
        included.set(key, candidate);
        addSets(candidate);
        grew = true;
      }
    }
  }
  return [...included.values()];
}

const judge = (model: UjgModel, kernel: KernelView, configuration: Configuration, candidates: readonly Candidate[], context: ConditionContext) =>
  evaluateEligibility(candidates, recognizedContext(model, kernel.representation.recognition, configuration, candidates, context));

function commitCandidate(model: UjgModel, kernel: KernelView, configuration: Configuration, candidate: Candidate, requirements: readonly MemberRequirement[], role: "required" | "intentional", achieved: boolean): ResolutionOutcome {
  if (candidate.unknown !== undefined) return { kind: "missing", frontier: movementFrontier(model, requirements, candidate)! };
  if (!candidate.resolvable) return { kind: "invalid", code: "unresolvable", reason: candidate.reason ?? `${candidate.edge} is not semantically resolvable` };
  const after = kernel.apply(configuration, candidate);
  return { kind: "progressed", role, candidate, after, achieved, ...(candidate.supported ? {} : { executionProblem: candidate.reason ?? "unsupported execution" }) };
}

type Narrowed =
  | Readonly<{ kind: "ok"; candidates: readonly Candidate[] }>
  | Readonly<{ kind: "missing"; frontier: Frontier }>
  | Readonly<{ kind: "invalid"; code: InvalidCode; reason: string }>;

/** Deduplicate unselected `EntrySelector` entries and narrow multi-destination groups by `requirements`. */
function narrowByRequirements(model: UjgModel, kernel: KernelView, configuration: Configuration, candidates: readonly Candidate[], requirements: readonly MemberRequirement[]): Narrowed {
  const groups = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const key = `${candidate.from.vertexOccurrence}\u0000${candidate.edge}\u0000${candidate.direction ?? ""}`;
    groups.set(key, [...groups.get(key) ?? [], candidate]);
  }
  const kept: Candidate[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) { kept.push(...group); continue; }
    if (group[0]!.unknown?.kind === "selection") { kept.push(group[0]!); continue; }
    const target = group[0]!.targetMember;
    if (target && requirements.some((item) => item.collection === target.collection)) {
      const locators = locatorsOf(model, target.collection, requirements);
      const { status, recognized } = qualifyingMembers(kernel.representation.recognition, target.collection, target.scope, locators);
      if (status === "unknown") return { kind: "missing", frontier: { kind: "objective", collection: target.collection, scope: target.scope, locators } };
      if (status === "incomplete") return { kind: "invalid", code: "member-unresolved", reason: `Incomplete recognition for ${target.collection}` };
      const qualifying = qualifyingDestinations(model, kernel, configuration, group, requirements);
      if (!qualifying.length) return { kind: "invalid", code: "member-unresolved", reason: `None of ${recognized} recognized members of ${target.collection} qualifies` };
      kept.push(...qualifying);
      continue;
    }
    const qualifying = requirements.length ? qualifyingDestinations(model, kernel, configuration, group, requirements) : [];
    kept.push(...(qualifying.length ? qualifying : group));
  }
  return { kind: "ok", candidates: kept };
}

function resolveRequired(model: UjgModel, kernel: KernelView, configuration: Configuration, required: readonly Candidate[], context: ConditionContext, requirements: readonly MemberRequirement[]): ResolutionOutcome {
  const judged = judge(model, kernel, configuration, required, context);
  if (judged.diagnostics.length) return { kind: "invalid", code: "condition-conflict", reason: judged.diagnostics[0]!.message };
  if (!judged.eligible.length) return { kind: "invalid", code: "unresolved-guard", reason: `No eligible required exit continuation: ${required.map((c) => c.edge).join(", ")}` };
  const narrowed = narrowByRequirements(model, kernel, configuration, judged.eligible.map((item) => item.candidate), requirements);
  if (narrowed.kind !== "ok") return narrowed;
  if (narrowed.candidates.length > 1) return { kind: "ambiguous", reason: `Multiple required destinations for ${narrowed.candidates[0]!.edge}`, candidates: narrowed.candidates };
  return commitCandidate(model, kernel, configuration, narrowed.candidates[0]!, requirements, "required", false);
}

function resolveAction(model: UjgModel, kernel: KernelView, configuration: Configuration, permitted: readonly Candidate[], match: ActionMatch, context: ConditionContext, requirements: readonly MemberRequirement[]): ResolutionOutcome {
  const matched = permitted.filter((candidate) => matchesAction(model, configuration, candidate, match));
  if (!matched.length) {
    const held = kernel.candidates(configuration).filter((candidate) => matchesAction(model, configuration, candidate, match));
    if (held.length) return { kind: "invalid", code: "held", reason: `Matching transition ${held[0]!.edge} is offered but currently held (e.g. by an active invocation)` };
    return { kind: "invalid", code: "not-offered", reason: "No permitted transition matches the selection" };
  }
  const judged = judge(model, kernel, configuration, conditionSetClosure(matched, permitted), context);
  if (judged.diagnostics.length) return { kind: "invalid", code: "condition-conflict", reason: judged.diagnostics[0]!.message };
  const eligible: Candidate[] = [];
  const unresolved: string[] = [];
  const excluded: string[] = [];
  for (const candidate of matched) {
    const status = eligibilityOf(judged, candidate);
    if (status?.status === "eligible") eligible.push(candidate);
    else if (status?.status === "unresolved") unresolved.push(`${candidate.edge}: ${status.reason}`);
    else if (status?.status === "excluded") excluded.push(`${candidate.edge}: ${status.reason}`);
  }
  if (!eligible.length) {
    return unresolved.length
      ? { kind: "invalid", code: "unresolved-guard", reason: unresolved.join("; ") }
      : { kind: "invalid", code: "excluded", reason: excluded.join("; ") || "Excluded by Conditions" };
  }
  const narrowed = narrowByRequirements(model, kernel, configuration, eligible, requirements);
  if (narrowed.kind !== "ok") return narrowed;
  if (narrowed.candidates.length > 1) {
    return { kind: "ambiguous", reason: `Multiple permitted eligible candidates match: ${narrowed.candidates.map((c) => c.edge).join(", ")}`, candidates: narrowed.candidates };
  }
  return commitCandidate(model, kernel, configuration, narrowed.candidates[0]!, requirements, "intentional", true);
}

function resolveMember(model: UjgModel, kernel: KernelView, configuration: Configuration, subject: OccurrenceId | undefined, context: ConditionContext, requirements: readonly MemberRequirement[], limits: SearchLimits): ResolutionOutcome {
  const inScope = (id: OccurrenceId) => subject === undefined || withinScope(configuration, id, subject);
  const pending = currentRequirements(model, kernel.representation.recognition, configuration, requirements)
    .find((item) => item.source.status === "active" && inScope(item.source.id) && !item.satisfied);
  if (!pending) return { kind: "fulfilled", configuration };
  // Identify only the outermost unidentified stay in `pending`'s `ancestry` (matching `scopeOf` in `graph/position.ts:43-45`).
  const [unidentified] = ancestry(configuration, pending.source.id)
    .filter((item) => item.status === "active" && item.member === undefined && collectionOf(model.graph, item.vertex))
    .reverse();
  if (unidentified) {
    const collection = collectionOf(model.graph, unidentified.vertex)!.id;
    return { kind: "missing", frontier: { kind: "arrival", collection, vertex: unidentified.vertex, scope: scopeOf(configuration, unidentified), entry: unidentified.entry, locators: locatorsOf(model, collection, requirements) } };
  }
  if (pending.status === "unknown") {
    const collection = pending.requirements[0]!.collection;
    return { kind: "missing", frontier: { kind: "objective", collection, scope: scopeOf(configuration, pending.source), locators: locatorsOf(model, collection, requirements) } };
  }
  try {
    const path = memberPath({ configuration }, pending, {
      within: "the selection",
      limits,
      moves: ({ configuration: cfg }) => {
        const pool = subject ? stepCandidates(cfg, kernel.permittedMoves(cfg), subject) : kernel.permittedMoves(cfg);
        return judge(model, kernel, cfg, pool, context).eligible.map((item) => item.candidate);
      },
      take: ({ configuration: cfg }, move) => ({ configuration: kernel.apply(cfg, move) })
    });
    return commitCandidate(model, kernel, configuration, path[0]!, requirements, "intentional", path.length === 1);
  } catch (error) {
    if (error instanceof UjgCompileError) return { kind: "invalid", code: "member-unresolved", reason: error.message };
    throw error;
  }
}

/** Resolve one step from `configuration` under `selection`, using the unchanged `KernelView`. */
export function resolve(model: UjgModel, configuration: Configuration, selection: Selection, options: ResolveOptions): ResolutionOutcome {
  const { kernel, subject, context = emptyConditionContext, requirements = [], limits = defaultLimits } = options;
  const permitted = subject ? stepCandidates(configuration, kernel.permittedMoves(configuration), subject) : kernel.permittedMoves(configuration);
  const required = permitted.filter((candidate) => candidate.required);
  if (required.length) return resolveRequired(model, kernel, configuration, required, context, requirements);
  if (selection.kind === "observe") {
    const lifecycleBlocker = kernel.completionBlocker(configuration);
    return { kind: "fulfilled", configuration, ...(lifecycleBlocker ? { lifecycleBlocker } : {}) };
  }
  if (selection.kind === "member") return resolveMember(model, kernel, configuration, subject, context, requirements, limits);
  return resolveAction(model, kernel, configuration, permitted, selection.match, context, requirements);
}

export type TakenStep = Readonly<{ role: "required" | "intentional"; candidate: Candidate; executionProblem?: string }>;

export type RunResult = Readonly<{
  outcome: Exclude<ResolutionOutcome, { kind: "progressed" }>;
  moves: readonly TakenStep[];
  configuration: Configuration;
}>;

/** Drive `resolve()` across a finite selection list (followed by an implicit `{ kind: "observe" }`). */
export function runFrom(
  model: UjgModel,
  start: Configuration,
  selections: readonly Selection[],
  options: ResolveOptions & Readonly<{ maxMoves?: number }>
): RunResult {
  const maxMoves = options.maxMoves ?? defaultMaxMoves;
  const moves: TakenStep[] = [];
  let configuration = start;
  let subject = options.subject;
  let index = 0;
  for (;;) {
    const selection: Selection = index < selections.length ? selections[index]! : { kind: "observe" };
    const outcome = resolve(model, configuration, selection, { ...options, ...(subject ? { subject } : {}) });
    if (outcome.kind === "fulfilled" && index < selections.length) {
      index++;
      continue;
    }
    if (outcome.kind !== "progressed") return { outcome, moves, configuration };
    if (moves.length >= maxMoves) return { outcome: { kind: "invalid", code: "limit-exceeded", reason: `Exceeded ${maxMoves} moves` }, moves, configuration };
    moves.push({ role: outcome.role, candidate: outcome.candidate, ...(outcome.executionProblem ? { executionProblem: outcome.executionProblem } : {}) });
    configuration = outcome.after;
    if (subject) subject = subjectAfter(configuration, outcome.candidate, subject);
    if (outcome.achieved) index++;
  }
}

export function runIntent(
  model: UjgModel,
  open: OpenRef & Readonly<{ session: SessionKey }>,
  selections: readonly Selection[],
  options: ResolveOptions & Readonly<{ maxMoves?: number; name?: string }>
): RunResult & Readonly<{ proposal: PathProposal }> {
  const start = options.kernel.open(open);
  const ran = runFrom(model, start, selections, options);
  const steps: ProposedStep[] = [{ open }, ...ran.moves.map((move): ProposedStep => ({ move: candidateRef(move.candidate), session: open.session }))];
  return { ...ran, proposal: Object.freeze({ name: options.name ?? "intent", steps: Object.freeze(steps) }) };
}

function rootFor(model: UjgModel, subject: Id): OpenRef {
  const select: Record<Id, Id> = {};
  let vertex = subject;
  for (let depth = 0; depth <= maxDepth; depth++) {
    const journey = model.graph.vertices.get(vertex)!.journey;
    if (journey === undefined) return { entry: vertex, select };
    const info = model.graph.journeys.get(journey)!;
    const entries = info.entries.filter((id) => model.graph.entries.get(id)!.state === vertex);
    const entry = entries.length === 1 ? entries[0]! : info.defaultEntry && entries.includes(info.defaultEntry) ? info.defaultEntry : (() => { throw new Error(`Cannot determine entry of ${journey} for ${vertex}`); })();
    const parents = holdersOf(model.graph, journey);
    if (!parents.length) return { entry, select };
    if (parents.length > 1) throw new Error(`${journey} has multiple containing CompositeStates`);
    select[journey] = entry;
    vertex = parents[0]!.id;
  }
  throw new Error(`Independent arrival for ${subject} exceeds ${maxDepth} levels`);
}

export type ScenarioRunResult = Readonly<{
  outcome: Exclude<ResolutionOutcome, { kind: "progressed" }>;
  moves: readonly TakenStep[];
  proposal: PathProposal;
}>;

/** Drive `resolve()` across an expanded `ScenarioAuthority` so the resulting proposal can be checked by `replay()`. */
export function runScenarioIntent(
  model: UjgModel,
  authority: ScenarioAuthority,
  selectionsByStep: readonly (readonly Selection[])[],
  options: Readonly<{ kernel: KernelView; maxMoves?: number; limits?: SearchLimits }>
): ScenarioRunResult {
  const { kernel } = options;
  const sessions = new Map<string, { key: SessionKey; configuration: Configuration; experienced: Set<OccurrenceId> }>();
  const steps: ProposedStep[] = [];
  const moves: TakenStep[] = [];
  let lastOutcome: Exclude<ResolutionOutcome, { kind: "progressed" }> | undefined;

  for (const [index, step] of authority.steps.entries()) {
    const provenance = stepProvenance(step);
    const { fresh } = subjectArrivals(sessions.values(), step.subject, (session) => session.experienced);
    let sessionKey: SessionKey;
    let configuration: Configuration;
    let subject: OccurrenceId;
    if (fresh.length === 1) {
      sessionKey = fresh[0]!.session.key;
      configuration = fresh[0]!.session.configuration;
      subject = fresh[0]!.occurrence;
      steps.push({ arrive: { session: sessionKey, subject: step.subject }, provenance });
    } else {
      const open = rootFor(model, step.subject);
      configuration = kernel.open(open);
      const match = compositeOccurrences(configuration, step.subject)[0]!;
      const assigned = assignmentFor(model, configuration, match.children, step.subject);
      sessionKey = { personaId: assigned.personaId, touchpointId: assigned.touchpointId };
      subject = match.id;
      steps.push({ open: { ...open, session: sessionKey }, provenance });
    }
    const ran = runFrom(model, configuration, selectionsByStep[index] ?? [], {
      kernel, subject,
      context: conditionContextFor(step, authority.assumptions),
      requirements: stepRequirements(model, step, authority.members),
      ...(options.limits ? { limits: options.limits } : {}),
      ...(options.maxMoves === undefined ? {} : { maxMoves: options.maxMoves })
    });
    moves.push(...ran.moves);
    steps.push(...ran.moves.map((move): ProposedStep => ({ move: candidateRef(move.candidate), session: sessionKey, provenance })));
    lastOutcome = ran.outcome;
    if (ran.outcome.kind !== "fulfilled") break;
    const prev = sessions.get(sessionId(sessionKey));
    sessions.set(sessionId(sessionKey), { key: sessionKey, configuration: ran.configuration, experienced: new Set([...prev?.experienced ?? [], subject]) });
  }
  return {
    outcome: lastOutcome!,
    moves,
    proposal: Object.freeze({ name: authority.scenario, steps: Object.freeze(steps) })
  };
}

export type ProbeStats = Readonly<{ popped: number; generated: number; foundCount: number; truncated: boolean }>;

export type UniquePathResult =
  | Readonly<{ kind: "unique"; path: readonly Candidate[]; stats: ProbeStats }>
  | Readonly<{ kind: "ambiguous"; paths: readonly (readonly Candidate[])[]; stats: ProbeStats }>
  | Readonly<{ kind: "invalid"; reason: string; stats: ProbeStats }>;

/**
 * Standalone investigative probe for Case J only (not part of `resolve()`).
 * Plain bounded BFS over path prefixes with a path-local `visited` set of `configurationKey`
 * (existing `breadthFirst` in `src/planner/search.ts` uses a single global `visited` set, which
 * collapses distinct paths converging on the same intermediate or goal state). No backward
 * relevance closure, no subsequence dominance, and no frontier-path analysis.
 */
export function findUniquePath(
  model: UjgModel,
  start: Configuration,
  match: ActionMatch,
  options: ResolveOptions
): UniquePathResult {
  const { kernel, subject, context = emptyConditionContext, requirements = [], limits = defaultLimits } = options;
  const queue: Array<{ configuration: Configuration; subject?: OccurrenceId; path: readonly Candidate[]; visited: ReadonlySet<string> }> = [
    { configuration: start, ...(subject ? { subject } : {}), path: [], visited: new Set([configurationKey(start)]) }
  ];
  const found: (readonly Candidate[])[] = [];
  let popped = 0;
  let generated = 0;
  let truncated = false;
  const stats = (): ProbeStats => ({ popped, generated, foundCount: found.length, truncated });

  while (queue.length) {
    const node = queue.shift()!;
    popped++;
    const permitted = node.subject ? stepCandidates(node.configuration, kernel.permittedMoves(node.configuration), node.subject) : kernel.permittedMoves(node.configuration);
    const required = permitted.filter((c) => c.required);
    if (required.length) {
      const next = resolveRequired(model, kernel, node.configuration, required, context, requirements);
      if (next.kind === "progressed") {
        const nextPath = [...node.path, next.candidate];
        const key = configurationKey(next.after);
        if (nextPath.length >= limits.maxDepth || generated >= limits.maxConfigurations) { truncated = true; continue; }
        if (node.visited.has(key)) continue;
        const nextSub = node.subject ? subjectAfter(next.after, next.candidate, node.subject) : undefined;
        queue.push({ configuration: next.after, ...(nextSub ? { subject: nextSub } : {}), path: nextPath, visited: new Set([...node.visited, key]) });
        generated++;
      }
      continue;
    }
    const eligible = judge(model, kernel, node.configuration, permitted, context).eligible
      .map((item) => item.candidate)
      .filter((c) => c.resolvable && c.unknown === undefined);
    const narrowed = narrowByRequirements(model, kernel, node.configuration, eligible, requirements);
    if (narrowed.kind !== "ok") continue;
    for (const candidate of narrowed.candidates) {
      const nextPath = [...node.path, candidate];
      if (matchesAction(model, node.configuration, candidate, match)) {
        found.push(nextPath);
        if (found.length >= 2) return { kind: "ambiguous", paths: found, stats: stats() };
        continue;
      }
      if (nextPath.length >= limits.maxDepth) { truncated = true; continue; }
      const after = kernel.apply(node.configuration, candidate);
      const key = configurationKey(after);
      if (node.visited.has(key)) continue;
      if (generated >= limits.maxConfigurations) { truncated = true; continue; }
      const nextSub = node.subject ? subjectAfter(after, candidate, node.subject) : undefined;
      queue.push({ configuration: after, ...(nextSub ? { subject: nextSub } : {}), path: nextPath, visited: new Set([...node.visited, key]) });
      generated++;
    }
  }
  if (!truncated && found.length === 1) return { kind: "unique", path: found[0]!, stats: stats() };
  return { kind: "invalid", reason: truncated ? "Search limit reached before confirming uniqueness" : "No matching simple path found", stats: stats() };
}
