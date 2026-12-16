// The built-in step-level Scenario selector: expands the selected Scenario and advances one semantic relationship at a
// time from an immutable cursor. Immediate required exit continuations and active member objectives (via `memberPath`)
// resolve without consuming the intentional selection cursor. Automatic progression (`occurrenceOnce`), scheduling
// (`roundRobin`), `incomingCrossings`, `resolutionState` cycle hashing, and `"quiescent"` completion are removed.
import type { JourneySourceReferences } from "@journey-mesh/execution-model";

import { unsupported } from "../../../errors.js";
import { candidateKey, candidateRef } from "../../../graph/candidates.js";
import { compositeOccurrences, journeyOccurrence, withinScope, type Configuration, type JourneyOccurrence, type OccurrenceId } from "../../../graph/configuration.js";
import { observableLeaves } from "../../../graph/invocation.js";
import { collectionOf, holdersOf } from "../../../graph/model.js";
import { scopeOf } from "../../../graph/position.js";
import { maxDepth, type OpenRef } from "../../../graph/scope.js";
import type { UjgModel } from "../../../model/model.js";
import { evaluateEligibility, type ConditionContext, type EligibilityResult } from "../../../modules/condition.js";
import type { Id } from "../../../modules/core.js";
import { expandScenario, selectScenario, type ExperienceStep } from "../../../modules/scenario.js";
import { assignmentFor } from "../../../surface/assignment.js";
import { changesSubjectMember, stepCandidates, stepProvenance, stepRequirements, subjectAfter, subjectArrivals, withinSubject, type ScenarioAuthority } from "../../authority.js";
import { conditionContextFor } from "../../conditions.js";
import { arrivalInAncestry, frontierOf, locatorsOf, movementFrontier, objectiveOf, type Frontier } from "../../frontier.js";
import type { Candidate, KernelView } from "../../kernel.js";
import { currentRequirements, memberPath, qualifyingDestinations, type MemberRequirement, type MemberSearch } from "../../members.js";
import { recognizedContext } from "../../recognition.js";
import {
  sessionId, type CandidateRef, type CompletionMode, type ConcreteFrontier, type ResolveInput, type Resolver,
  type Selector, type SelectorDecision, type SelectorStep, type SemanticSessionView, type SemanticView, type SessionKey
} from "../../resolver.js";
import { driveSelector } from "../../selector.js";
import { replayLimit } from "../../replay.js";
import { scenarioOptions, type MemberSelection, type MoveSelection, type ObserveSelection, type ParsedScenarioOptions, type SelectionItem } from "./options.js";

/** Why a Step's selection ended: its subject was left, its selections completed, or concrete evidence was missing. */
export type Endpoint = "exit" | "completed" | "frontier";

export const defaultMaxMoves = 256;
const maxConfigurations = 4096;

/** Immutable step-to-step cursor owned by `scenarioSelector`. Adopted by callers only after a decision is accepted. */
export type ScenarioCursor = Readonly<{
  stepIndex: number;
  active?: Readonly<{ session: SessionKey; subject: OccurrenceId; /** When a member transition replaces the subject stay, resolved from the authoritative next view without speculative `apply()`. */ subjectOwner?: OccurrenceId }>;
  experienced: Readonly<Record<string, readonly OccurrenceId[]>>;
  selectionIndex: number;
  /** Remaining moves of an in-flight bounded `memberPath()` traversal (never a whole-experience proposal). */
  pendingMemberMoves: readonly CandidateRef[];
  endpoints: readonly string[];
}>;

const initialCursor: ScenarioCursor = Object.freeze({
  stepIndex: 0, experienced: Object.freeze({}), selectionIndex: 0, pendingMemberMoves: Object.freeze([]), endpoints: Object.freeze([])
});

const emptyOptions: ParsedScenarioOptions = Object.freeze({ members: Object.freeze([]), completion: "reject-active-invocations" });

type ActiveContext = Readonly<{
  model: UjgModel;
  view: SemanticView;
  step: ExperienceStep;
  where: string;
  provenance: JourneySourceReferences;
  session: SemanticSessionView;
  subject: OccurrenceId;
  conditionContext: ConditionContext;
  requirements: readonly MemberRequirement[];
  parsed: ParsedScenarioOptions;
}>;

type StepAdvance =
  | Readonly<{ kind: "emit"; result: SelectorStep<ScenarioCursor> }>
  | Readonly<{ kind: "advance"; context: ScenarioCursor }>;

const emit = (context: ScenarioCursor, decision: SelectorDecision): StepAdvance =>
  ({ kind: "emit", result: Object.freeze({ context: Object.freeze(context), decision: Object.freeze(decision) }) });

const sortedEdges = (candidates: readonly Candidate[]) => candidates.map((item) => item.edge).sort();
const isCurrent = (configuration: Configuration, subject: OccurrenceId) =>
  configuration.composites.has(subject) || configuration.journeys.get(subject)?.status === "active";
const inSubject = (configuration: Configuration, stay: JourneyOccurrence, subject: OccurrenceId) =>
  withinScope(configuration, stay.id, subject) || stay.vertexOccurrence === subject;
const experiencedSet = (cursor: ScenarioCursor, key: SessionKey) => new Set(cursor.experienced[sessionId(key)] ?? []);

function withExperienced(experienced: ScenarioCursor["experienced"], key: SessionKey, occurrence: OccurrenceId): ScenarioCursor["experienced"] {
  const id = sessionId(key);
  const current = experienced[id] ?? [];
  return current.includes(occurrence) ? experienced : Object.freeze({ ...experienced, [id]: Object.freeze([...current, occurrence]) });
}

function needs(cursor: ScenarioCursor, session: SessionKey, frontier: Frontier, where: string): StepAdvance {
  const full: ConcreteFrontier = { session, ...frontier };
  return emit(cursor, { kind: "needs", frontier: full, evidence: { endpoints: [...cursor.endpoints, `${where}: frontier`] } });
}

function moved(
  { provenance, subject, session }: Pick<ActiveContext, "provenance" | "subject" | "session">,
  cursor: ScenarioCursor,
  candidate: Candidate,
  selectionIndex: number,
  pendingMemberMoves: readonly CandidateRef[] = []
): StepAdvance {
  const subjectOwner = candidate.resolvable && changesSubjectMember(candidate, subject) ? candidate.source : undefined;
  const active = Object.freeze({ session: session.key, subject, ...(subjectOwner ? { subjectOwner } : {}) });
  const next: ScenarioCursor = { ...cursor, active, selectionIndex, pendingMemberMoves: Object.freeze(pendingMemberMoves) };
  return emit(next, { kind: "move", session: session.key, candidate: candidateRef(candidate), provenance });
}

function resolveActiveSubject(cursor: ScenarioCursor, session: SemanticSessionView): ScenarioCursor {
  const owner = cursor.active?.subjectOwner;
  if (owner === undefined) return cursor;
  const nextSubject = session.configuration.journeys.get(owner)?.vertexOccurrence ?? cursor.active!.subject;
  return Object.freeze({
    ...cursor,
    active: Object.freeze({ session: cursor.active!.session, subject: nextSubject }),
    experienced: withExperienced(cursor.experienced, cursor.active!.session, nextSubject)
  });
}

function judge(ctx: Pick<ActiveContext, "model" | "view" | "conditionContext">, configuration: Configuration, candidates: readonly Candidate[]): EligibilityResult<Candidate> {
  const judged = evaluateEligibility(candidates, recognizedContext(ctx.model, ctx.view.kernel.representation.recognition, configuration, candidates, ctx.conditionContext));
  if (judged.diagnostics.length) unsupported(judged.diagnostics[0]!.message);
  return judged;
}

function memberSearch(ctx: ActiveContext): MemberSearch<Readonly<{ configuration: Configuration; subject: OccurrenceId }>> {
  return {
    within: "the Step",
    limits: { maxDepth: defaultMaxMoves, maxConfigurations },
    moves: (point) => judge(ctx, point.configuration, stepCandidates(point.configuration, ctx.view.kernel.permittedMoves(point.configuration), point.subject)).eligible.map((item) => item.candidate),
    take(point, candidate) {
      const configuration = ctx.view.kernel.apply(point.configuration, candidate);
      return { configuration, subject: subjectAfter(configuration, candidate, point.subject) };
    }
  };
}

function assertSessionsReady(sessions: ReadonlyMap<string, SemanticSessionView>, completion: CompletionMode): void {
  for (const session of sessions.values()) {
    if (session.blocker?.kind === "required") unsupported(`Step ends before ${session.blocker.description}`);
  }
  if (completion === "allow-active-invocations") return;
  for (const session of sessions.values()) {
    if (session.blocker?.kind === "constraint") unsupported(`Step ends with unfinished ${session.blocker.description}`);
  }
}

function advanceStep(ctx: ActiveContext, cursor: ScenarioCursor, endpoint: "exit" | "completed", selectionIndex: number, totalSteps: number): StepAdvance {
  const mode = cursor.stepIndex + 1 >= totalSteps ? ctx.parsed.completion : "reject-active-invocations";
  assertSessionsReady(ctx.view.sessions, mode);
  return { kind: "advance", context: Object.freeze({ ...cursor, stepIndex: cursor.stepIndex + 1, active: undefined, selectionIndex, pendingMemberMoves: Object.freeze([]), endpoints: Object.freeze([...cursor.endpoints, `${ctx.where}: ${endpoint}`]) }) };
}

function consumePendingMember(ctx: ActiveContext, cursor: ScenarioCursor): StepAdvance | undefined {
  if (!cursor.pendingMemberMoves.length) return undefined;
  const [first, ...rest] = cursor.pendingMemberMoves;
  const key = candidateKey(first!);
  const matched = ctx.session.permitted.find((item) => candidateKey(item) === key);
  if (!matched) return undefined;
  return moved(ctx, cursor, matched, cursor.selectionIndex, rest);
}

function consumeRequired(ctx: ActiveContext, cursor: ScenarioCursor): StepAdvance | undefined {
  const { session, where, model, requirements, view } = ctx;
  const candidates = stepCandidates(session.configuration, session.permitted, ctx.subject);
  if (!candidates.some((candidate) => candidate.required)) return undefined;
  const required = selectRequired(model, view.kernel, session.configuration, candidates, judge(ctx, session.configuration, candidates), requirements);
  const lacking = movementFrontier(model, requirements, required);
  return lacking ? needs(cursor, session.key, lacking, where) : moved(ctx, cursor, required, cursor.selectionIndex);
}

function drainStepRequirements(ctx: ActiveContext, cursor: ScenarioCursor, missing: Frontier | undefined): StepAdvance | undefined {
  const { model, view, session, requirements, where, subject } = ctx;
  const { configuration } = session;
  if (missing) return needs(cursor, session.key, missing, where);
  const pending = currentRequirements(model, view.kernel.representation.recognition, configuration, requirements).find((item) => !item.satisfied);
  if (!pending) return undefined;
  const [first, ...rest] = memberPath({ configuration, subject }, pending, memberSearch(ctx));
  return moved(ctx, cursor, first!, cursor.selectionIndex, rest.map(candidateRef));
}

function scopedRequirementFrontier(ctx: ActiveContext, requirements: readonly MemberRequirement[]): Frontier | undefined {
  if (!requirements.length) return undefined;
  const collections = new Set(requirements.map((item) => item.collection));
  const stays = [...ctx.session.configuration.journeys.values()].filter((stay) =>
    stay.status === "active" && collections.has(collectionOf(ctx.model.graph, stay.vertex)?.id ?? "") && inSubject(ctx.session.configuration, stay, ctx.subject));
  return arrivalInAncestry(ctx.model, ctx.session.configuration, stays, requirements) ?? objectiveOf(ctx.model, ctx.view.kernel, ctx.session.configuration, requirements);
}

function selectObserve(ctx: ActiveContext, cursor: ScenarioCursor, item: ObserveSelection, index: number): StepAdvance {
  const { model, session, subject, where, provenance, requirements } = ctx;
  const matches = observableLeaves(session.configuration).filter((leaf) =>
    leaf.vertex === item.observe && (item.journey === undefined || leaf.journey === item.journey) && inSubject(session.configuration, leaf, subject));
  if (!matches.length) unsupported(`Observe selection ${item.observe} is not an active State in ${where}`);
  if (matches.length > 1) unsupported(`Ambiguous observe selection ${item.observe} in ${where}`);
  const leaf = matches[0]!;
  const missing = arrivalInAncestry(model, session.configuration, [leaf], requirements);
  if (missing) return needs(cursor, session.key, missing, where);
  const stay = Object.freeze({ session: session.key, occurrence: leaf.id, vertex: leaf.vertex, vertexOccurrence: leaf.vertexOccurrence });
  return emit({ ...cursor, selectionIndex: index + 1 }, { kind: "observe", stay, provenance });
}

function selectMember(ctx: ActiveContext, cursor: ScenarioCursor, item: MemberSelection, index: number): StepAdvance | undefined {
  const { model, view, session, subject, where, requirements } = ctx;
  const { configuration } = session;
  const stays = [...configuration.journeys.values()].filter((stay) =>
    stay.status === "active" && collectionOf(model.graph, stay.vertex)?.id === item.member.collection && inSubject(configuration, stay, subject));
  if (!stays.length) unsupported(`Member objective ${item.member.collection} is not active in ${where}`);
  const extra: MemberRequirement = { id: item.member.collection, collection: item.member.collection, locators: [item.member.locator] };
  const combined = [...requirements, extra];
  const missingArrival = arrivalInAncestry(model, configuration, stays, combined);
  if (missingArrival) return needs(cursor, session.key, missingArrival, where);
  const objectives = currentRequirements(model, view.kernel.representation.recognition, configuration, combined).filter((entry) => stays.some((stay) => stay.id === entry.source.id));
  const unknown = objectives.find((entry) => entry.status === "unknown");
  if (unknown) return needs(cursor, session.key, { kind: "objective", collection: item.member.collection, scope: scopeOf(configuration, unknown.source), locators: locatorsOf(model, item.member.collection, combined) }, where);
  const pending = objectives.find((entry) => !entry.satisfied);
  if (!pending) return undefined;
  const [first, ...rest] = memberPath({ configuration, subject }, pending, memberSearch(ctx));
  return moved(ctx, cursor, first!, index, rest.map(candidateRef));
}

function matchesMove(model: UjgModel, configuration: Configuration, candidate: Candidate, item: MoveSelection): boolean {
  const checks: readonly (readonly [string | undefined, string | undefined])[] = [
    [item.command, candidate.command],
    [item.transition, candidate.edge],
    [item.journey, journeyOccurrence(configuration, candidate.source).journey],
    [item.state, candidate.from.vertex],
    [item.target, candidate.target],
    [item.direction, candidate.direction],
    [item.effect, model.effect.transitionEffects.get(candidate.edge)]
  ];
  return checks.every(([expected, actual]) => expected === undefined || expected === actual);
}

const describeSelection = (item: SelectionItem): string => JSON.stringify(item);
const sourceLabel = (configuration: Configuration, source: OccurrenceId) => `${journeyOccurrence(configuration, source).journey} (${source})`;

function pickSingle(ctx: ActiveContext, cursor: ScenarioCursor, candidate: Candidate, nextIndex: number): StepAdvance {
  const lacking = movementFrontier(ctx.model, ctx.requirements, candidate);
  if (lacking) return needs(cursor, ctx.session.key, lacking, ctx.where);
  if (!candidate.resolvable) unsupported(`Blocked at ${sourceLabel(ctx.session.configuration, candidate.source)}: ${candidate.edge}: ${candidate.reason ?? "unsupported movement"}`);
  return moved(ctx, cursor, candidate, nextIndex);
}

function failUnmatchedMove(ctx: ActiveContext, item: MoveSelection, judged: EligibilityResult<Candidate>, matchedKeys: ReadonlySet<string>): never {
  const unresolved = judged.unresolved.find((entry) => matchedKeys.has(candidateKey(entry.candidate)));
  if (unresolved) unsupported(`Blocked at ${sourceLabel(ctx.session.configuration, unresolved.candidate.source)}: ${unresolved.candidate.edge}: ${unresolved.reason}`);
  const excluded = judged.excluded.find((entry) => matchedKeys.has(candidateKey(entry.candidate)));
  if (excluded) unsupported(`Selection in ${ctx.where} is excluded: ${excluded.candidate.edge}: ${excluded.reason}`);
  const held = ctx.session.candidates.filter((candidate) => (withinSubject(ctx.session.configuration, candidate, ctx.subject) || inSubject(ctx.session.configuration, journeyOccurrence(ctx.session.configuration, candidate.source), ctx.subject)) && matchesMove(ctx.model, ctx.session.configuration, candidate, item));
  if (held.length) unsupported(`Selection in ${ctx.where} is held: ${sortedEdges(held).join(", ")}`);
  return unsupported(`Selection in ${ctx.where} is not offered: ${describeSelection(item)}`);
}

function selectMove(ctx: ActiveContext, cursor: ScenarioCursor, item: MoveSelection, index: number): StepAdvance {
  const { model, view, session, subject, requirements, where } = ctx;
  const { configuration } = session;
  const candidates = stepCandidates(configuration, session.permitted, subject);
  const matched = candidates.filter((candidate) => matchesMove(model, configuration, candidate, item));
  const missing = arrivalInAncestry(model, configuration, matched.map((candidate) => journeyOccurrence(configuration, candidate.source)), requirements);
  if (missing) return needs(cursor, session.key, missing, where);
  const judged = judge(ctx, configuration, candidates);
  const matchedKeys = new Set(matched.map(candidateKey));
  const eligible = undecided(model, view.kernel, configuration, judged.eligible.map((entry) => entry.candidate).filter((candidate) => matchedKeys.has(candidateKey(candidate))), requirements);
  if (eligible.length === 1) return pickSingle(ctx, cursor, eligible[0]!, index + 1);
  if (eligible.length > 1) unsupported(`Ambiguous selection in ${where}: ${sortedEdges(eligible).join(", ")}`);
  return failUnmatchedMove(ctx, item, judged, matchedKeys);
}

function selectExplicit(ctx: ActiveContext, cursor: ScenarioCursor, expanded: readonly ExperienceStep[]): StepAdvance {
  const items = ctx.parsed.select!;
  let index = cursor.selectionIndex;
  while (index < items.length) {
    const item = items[index]!;
    if (item.step !== undefined && item.step !== ctx.step.step) {
      if (!expanded.slice(cursor.stepIndex + 1).some((remaining) => remaining.step === item.step)) {
        unsupported(`Selection targets Step ${item.step}, which is not remaining after ${ctx.where}`);
      }
      return advanceStep(ctx, cursor, "completed", index, expanded.length);
    }
    if ("observe" in item) return selectObserve(ctx, cursor, item, index);
    if ("member" in item) {
      const pending = selectMember(ctx, cursor, item, index);
      if (pending) return pending;
      index++;
      continue;
    }
    return selectMove(ctx, cursor, item, index);
  }
  return advanceStep(ctx, cursor, "completed", index, expanded.length);
}

/**
 * Temporary Checkpoint 1–4 compatibility for single-path linear Scenarios without `resolver.options.select` (keeps
 * committed example materialisations with `resolver: null` valid until Checkpoint 5 refreshes generated documents).
 * Takes a move only when one eligible candidate exists; fails closed on branches with no progression/scheduling state.
 */
function selectUnambiguous(ctx: ActiveContext, cursor: ScenarioCursor, totalSteps: number): StepAdvance {
  const { configuration } = ctx.session;
  const offered = undecided(ctx.model, ctx.view.kernel, configuration, stepCandidates(configuration, ctx.session.permitted, ctx.subject), ctx.requirements);
  const judged = judge(ctx, configuration, offered);
  const possible = [...judged.eligible.map((entry) => entry.candidate), ...judged.unresolved.map((entry) => entry.candidate)];
  if (!possible.length) return advanceStep(ctx, cursor, "completed", cursor.selectionIndex, totalSteps);
  if (possible.length > 1) unsupported(`Ambiguous selection in ${ctx.where}: ${sortedEdges(possible).join(", ")}; specify resolver.options.select to choose`);
  const unresolved = judged.unresolved[0];
  if (unresolved) unsupported(`Blocked at ${sourceLabel(configuration, unresolved.candidate.source)}: ${unresolved.candidate.edge}: ${unresolved.reason}`);
  return pickSingle(ctx, cursor, possible[0]!, cursor.selectionIndex);
}

function stepActive(ctx: ActiveContext, cursor: ScenarioCursor, expanded: readonly ExperienceStep[]): StepAdvance {
  const pendingMember = consumePendingMember(ctx, cursor);
  if (pendingMember) return pendingMember;
  const required = consumeRequired(ctx, cursor);
  if (required) return required;
  if (!isCurrent(ctx.session.configuration, ctx.subject)) return advanceStep(ctx, cursor, "exit", cursor.selectionIndex, expanded.length);
  const missing = ctx.parsed.select === undefined
    ? frontierOf(ctx.model, ctx.view.kernel, ctx.session.configuration, ctx.requirements)
    : scopedRequirementFrontier(ctx, ctx.requirements);
  const requirement = drainStepRequirements(ctx, cursor, missing);
  if (requirement) return requirement;
  return ctx.parsed.select !== undefined ? selectExplicit(ctx, cursor, expanded) : selectUnambiguous(ctx, cursor, expanded.length);
}

function enterStep(model: UjgModel, view: SemanticView, cursor: ScenarioCursor, step: ExperienceStep): SelectorStep<ScenarioCursor> {
  const where = step.scenarioPath.join(" > ");
  const provenance = stepProvenance(step);
  const { current, fresh } = subjectArrivals(view.sessions.values(), step.subject, (session) => experiencedSet(cursor, session.key));
  if (fresh.length > 1) unsupported(`${where}: ${step.subject} is current in several places; arrival is ambiguous`);
  if (fresh.length === 1) {
    const { session, occurrence } = fresh[0]!;
    const next: ScenarioCursor = { ...cursor, active: Object.freeze({ session: session.key, subject: occurrence }), experienced: withExperienced(cursor.experienced, session.key, occurrence) };
    return Object.freeze({ context: Object.freeze(next), decision: Object.freeze({ kind: "enter", arrive: { session: session.key, subject: step.subject }, provenance }) });
  }
  if (current.length) unsupported(`${where}: ${step.subject} is a retained occurrence already experienced (${current[0]!.occurrence}); experiencing it again as a new Step is not supported`);
  const open = rootFor(model, step.subject);
  const configuration = view.kernel.open(open);
  const subjects = compositeOccurrences(configuration, step.subject);
  if (subjects.length !== 1) unsupported(`${where}: opening ${open.entry} makes ${step.subject} current ${subjects.length} times`);
  const assignment = assignmentFor(model, configuration, subjects[0]!.children, step.subject);
  const key: SessionKey = { personaId: assignment.personaId, touchpointId: assignment.touchpointId };
  if (view.sessions.has(sessionId(key))) unsupported(`${where}: ${step.subject} is not current in the session of ${key.personaId} on ${key.touchpointId}; entering it again independently is not supported`);
  const next: ScenarioCursor = { ...cursor, active: Object.freeze({ session: key, subject: subjects[0]!.id }), experienced: withExperienced(cursor.experienced, key, subjects[0]!.id) };
  return Object.freeze({ context: Object.freeze(next), decision: Object.freeze({ kind: "enter", open: { ...open, session: key }, provenance }) });
}

/** Step-level selector for a Scenario with validated `parsed` options and optional compiler-built `authority`. */
export function scenarioSelector(model: UjgModel, parsed: ParsedScenarioOptions = emptyOptions, authority?: ScenarioAuthority, selection?: string): Selector<ScenarioCursor> {
  const scenario = authority ? authority.scenario : selectScenario(model, selection);
  const expanded = authority ? authority.steps : expandScenario(model.scenario, scenario);
  const fixtures = authority?.members ?? parsed.members;
  return Object.freeze({
    name: "scenario",
    completion: parsed.completion,
    initialContext: () => initialCursor,
    select(currentModel: UjgModel, view: SemanticView, context: ScenarioCursor) {
      let cursor = context;
      for (;;) {
        if (!cursor.active) {
          if (cursor.stepIndex < expanded.length) return enterStep(currentModel, view, cursor, expanded[cursor.stepIndex]!);
          if (parsed.select && cursor.selectionIndex < parsed.select.length) {
            unsupported(`Unconsumed selection after Scenario ${scenario} completed: ${describeSelection(parsed.select[cursor.selectionIndex]!)}`);
          }
          assertSessionsReady(view.sessions, parsed.completion);
          return Object.freeze({ context: cursor, decision: Object.freeze({ kind: "complete", evidence: { endpoints: cursor.endpoints } }) });
        }
        const step = expanded[cursor.stepIndex]!;
        const session = view.sessions.get(sessionId(cursor.active.session));
        if (!session) unsupported(`Session ${sessionId(cursor.active.session)} is not open`);
        cursor = resolveActiveSubject(cursor, session);
        const active: ActiveContext = {
          model: currentModel, view, step, where: step.scenarioPath.join(" > "), provenance: stepProvenance(step),
          session, subject: cursor.active!.subject, conditionContext: conditionContextFor(step, authority?.assumptions),
          requirements: stepRequirements(currentModel, step, fixtures), parsed
        };
        const outcome = stepActive(active, cursor, expanded);
        if (outcome.kind === "emit") return outcome.result;
        cursor = outcome.context;
      }
    }
  });
}

/** Temporary Checkpoint 1 `Resolver` wrapper over `scenarioSelector` and `driveSelector`. Has no named policies. */
export function scenarioResolver(authority?: ScenarioAuthority): Resolver {
  return Object.freeze({
    name: "scenario",
    resolve(input: ResolveInput) {
      const parsed = scenarioOptions(input.model, input.options);
      const scenario = authority ? authority.scenario : selectScenario(input.model, input.selection);
      const selector = scenarioSelector(input.model, parsed, authority, input.selection);
      const limit = parsed.select === undefined ? defaultMaxMoves : replayLimit;
      return [driveSelector(input.model, input.kernel, scenario, selector, limit).proposal];
    }
  });
}

/** Alternatives of one movement differing only in an unresolved EntrySelector selection or concrete destinations. */
function undecided(model: UjgModel, kernel: KernelView, configuration: Configuration, candidates: readonly Candidate[], requirements: readonly MemberRequirement[]): readonly Candidate[] {
  const movements = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const movement = `${candidate.from.vertexOccurrence}\u0000${candidate.edge}\u0000${candidate.direction ?? ""}`;
    movements.set(movement, [...movements.get(movement) ?? [], candidate]);
  }
  return [...movements.values()].flatMap((alternatives) => {
    if (alternatives.length < 2) return alternatives;
    if (alternatives[0]!.unknown?.kind === "selection") return alternatives.slice(0, 1);
    const qualifying = qualifyingDestinations(model, kernel, configuration, alternatives, requirements);
    return qualifying.length ? qualifying : alternatives;
  });
}

function selectRequired(model: UjgModel, kernel: KernelView, configuration: Configuration, required: readonly Candidate[], { eligible }: EligibilityResult<Candidate>, requirements: readonly MemberRequirement[]): Candidate {
  const journey = journeyOccurrence(configuration, required[0]!.source).journey;
  if (!eligible.length) unsupported(`No eligible required exit continuation at ${journey}: ${required.map((item) => item.edge).join(", ")}`);
  const candidates = eligible.map((item) => item.candidate);
  const [chosen, ...others] = candidates.length === 1 ? candidates : qualifyingDestinations(model, kernel, configuration, candidates, requirements);
  if (!chosen || others.length) return unsupported(`Unresolved required destination of ${candidates[0]!.edge}: concrete alternatives require further resolution`);
  if (!chosen.resolvable && chosen.unknown === undefined) unsupported(`Required ${chosen.edge} at ${journey} (${chosen.source}) is not supported: ${chosen.reason}`);
  return chosen;
}

function rootFor(model: UjgModel, subject: Id): OpenRef {
  const select: Record<Id, Id> = {};
  let vertex = subject;
  for (let depth = 0; depth <= maxDepth; depth++) {
    const journey = model.graph.vertices.get(vertex)!.journey;
    if (journey === undefined) return { entry: vertex, select };
    const entry = entryAt(model, journey, vertex);
    const parents = holdersOf(model.graph, journey);
    if (!parents.length) return { entry, select };
    if (parents.length > 1) unsupported(`${subject}: ${journey} is a child of several CompositeStates; independent arrival needs a selected path`);
    select[journey] = entry;
    vertex = parents[0]!.id;
  }
  return unsupported(`${subject}: independent arrival exceeds ${maxDepth} levels`);
}

function entryAt(model: UjgModel, journeyId: Id, vertex: Id): Id {
  const journey = model.graph.journeys.get(journeyId)!;
  const entries = journey.entries.filter((id) => model.graph.entries.get(id)!.state === vertex);
  if (entries.length === 1) return entries[0]!;
  if (entries.length > 1 && journey.defaultEntry !== undefined && entries.includes(journey.defaultEntry)) return journey.defaultEntry;
  if (entries.length > 1) unsupported(`Several entries of ${journeyId} reach ${vertex}; independent arrival needs a selected entry`);
  return unsupported(`${vertex} is not the State of any JourneyEntry of ${journeyId}; it is reached only by movement, not by independent arrival`);
}
