// The built-in Scenario selector: chooses one semantic relationship at a time. Immediate required exit continuations and
// active member objectives (the first move of a `memberPath`) resolve without consuming the intentional selection cursor.
// Which Step is under way, its subject occurrence and its Condition circumstances are the verifier's, read from its
// projection; the cursor holds only how far the selection itself has come.
import type { JourneySourceReferences } from "@journey-mesh/execution-model";

import { unsupported } from "../../../errors.js";
import { candidateKey, candidateRef } from "../../../graph/candidates.js";
import { compositeOccurrences, journeyOccurrence, type Configuration, type OccurrenceId } from "../../../graph/configuration.js";
import { observableLeaves } from "../../../graph/invocation.js";
import { collectionOf, holdersOf } from "../../../graph/model.js";
import { scopeOf } from "../../../graph/position.js";
import { maxDepth, type OpenRef } from "../../../graph/scope.js";
import type { UjgModel } from "../../../model/model.js";
import type { ConditionContext, EligibilityResult } from "../../../modules/condition.js";
import type { Id } from "../../../modules/core.js";
import type { ExperienceStep } from "../../../modules/scenario.js";
import { assignmentFor } from "../../../surface/assignment.js";
import { currentStepSession, inSubject, stepCandidates, stepEligibility, stepProvenance, stepRequirements, subjectAfter, subjectArrivals, withinSubject, type ScenarioAuthority, type ScenarioProjection } from "../../authority.js";
import { arrivalInAncestry, guardFrontier, locatorsOf, movementFrontier, objectiveOf, type Frontier } from "../../frontier.js";
import type { Candidate, KernelView } from "../../kernel.js";
import { currentRequirements, memberPath, qualifyingDestinations, type MemberRequirement, type MemberSearch } from "../../members.js";
import { sessionId, type ProposedStep, type SessionKey } from "../../resolver.js";
import type { Ending, Selection, Selector, SemanticSession, SemanticView } from "../../selector.js";
import type { MemberSelection, MoveSelection, ObserveSelection, ParsedScenarioOptions, SelectionItem } from "./options.js";

/** Why a Step's selection ended: its subject was left, its selections completed, or concrete evidence was missing. */
export type Endpoint = "exit" | "completed" | "frontier";

export const defaultMaxMoves = 256;
const maxConfigurations = 4096;

/** Immutable selection progress, owned by `scenarioSelector` and adopted by callers only after a step is accepted. */
export type ScenarioCursor = Readonly<{
  selectionIndex: number;
  /** How each Step the selection has ended did end. The verifier's last entered Step is under way while it is not here. */
  endpoints: readonly string[];
}>;

const initialCursor: ScenarioCursor = Object.freeze({ selectionIndex: 0, endpoints: Object.freeze([]) });

type ActiveContext = Readonly<{
  model: UjgModel;
  view: SemanticView;
  step: ExperienceStep;
  /** The Steps after this one. */
  remaining: readonly ExperienceStep[];
  where: string;
  provenance: JourneySourceReferences;
  session: SemanticSession;
  permitted: readonly Candidate[];
  subject: OccurrenceId;
  conditionContext: ConditionContext;
  requirements: readonly MemberRequirement[];
  parsed: ParsedScenarioOptions;
}>;

/** A selection for the driver, or the cursor with which the next Step goes on. */
type StepAdvance = Selection<ScenarioCursor> | Readonly<{ advanced: ScenarioCursor }>;

const proposes = (context: ScenarioCursor, step: ProposedStep): Selection<ScenarioCursor> => Object.freeze({ context: Object.freeze(context), step: Object.freeze(step) });
const ends = (context: ScenarioCursor, end: Ending): Selection<ScenarioCursor> => Object.freeze({ context: Object.freeze(context), end: Object.freeze(end) });

const sortedEdges = (candidates: readonly Candidate[]) => candidates.map((item) => item.edge).sort();
const isCurrent = (configuration: Configuration, subject: OccurrenceId) =>
  configuration.composites.has(subject) || configuration.journeys.get(subject)?.status === "active";
function needs(cursor: ScenarioCursor, session: SessionKey, frontier: Frontier, where: string): StepAdvance {
  return ends(cursor, { frontier: { session, ...frontier }, evidence: { endpoints: [...cursor.endpoints, `${where}: frontier`] } });
}

function moved(
  { provenance, session }: Pick<ActiveContext, "provenance" | "session">,
  cursor: ScenarioCursor,
  candidate: Candidate,
  selectionIndex: number
): StepAdvance {
  return proposes({ ...cursor, selectionIndex }, { move: candidateRef(candidate), session: session.key, provenance });
}

/** Eligibility of `candidates`, refusing a conflict that bears on one of those about to be taken: any of them unless narrowed. */
function judge(ctx: Pick<ActiveContext, "model" | "view" | "conditionContext">, configuration: Configuration, candidates: readonly Candidate[], chosen = candidates): EligibilityResult<Candidate> {
  const { eligibility, conflicts: [conflict] } = stepEligibility(ctx.model, ctx.view.kernel.representation.recognition, configuration, candidates, ctx.conditionContext, chosen);
  if (conflict) unsupported(conflict.message);
  return eligibility;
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

/** Ends the Step under way. Whether it may end is the verifier's to decide, at the next arrival or at the end. */
function advanceStep(ctx: ActiveContext, cursor: ScenarioCursor, endpoint: "exit" | "completed", selectionIndex: number): StepAdvance {
  return { advanced: Object.freeze({ selectionIndex, endpoints: Object.freeze([...cursor.endpoints, `${ctx.where}: ${endpoint}`]) }) };
}

/** Asks for what the guards of `chosen`, and of their alternatives in a ConditionalTransitionSet, are judged over. */
function unjudged(ctx: ActiveContext, cursor: ScenarioCursor, candidates: readonly Candidate[], chosen = candidates): StepAdvance | undefined {
  const alternatives = candidates.filter((candidate) => chosen.some((item) => item === candidate
    || item.from.vertexOccurrence === candidate.from.vertexOccurrence && item.conditionSets.some((set) => candidate.conditionSets.includes(set))));
  const missing = guardFrontier(ctx.model, ctx.view.kernel, ctx.session.configuration, alternatives, ctx.requirements);
  return missing && needs(cursor, ctx.session.key, missing, ctx.where);
}

function consumeRequired(ctx: ActiveContext, cursor: ScenarioCursor): StepAdvance | undefined {
  const { session, where, model, requirements, view } = ctx;
  const candidates = stepCandidates(session.configuration, ctx.permitted, ctx.subject);
  const pending = candidates.filter((candidate) => candidate.required);
  if (!pending.length) return undefined;
  const asked = unjudged(ctx, cursor, candidates, pending);
  if (asked) return asked;
  const eligible = judge(ctx, session.configuration, candidates, pending).eligible.map((entry) => entry.candidate);
  if (!eligible.length) unsupported(`No eligible required exit continuation at ${journeyOccurrence(session.configuration, pending[0]!.source).journey}: ${pending.map((item) => item.edge).join(", ")}`);
  const required = selectRequired(model, view.kernel, session.configuration, eligible, requirements);
  if (!required) return towardMember(ctx, cursor, eligible);
  const lacking = movementFrontier(model, requirements, required);
  return lacking ? needs(cursor, session.key, lacking, where) : moved(ctx, cursor, required, cursor.selectionIndex);
}

const memberRequirement = ({ member }: MemberSelection): MemberRequirement => ({ id: member.collection, collection: member.collection, locators: [member.locator] });

/** The members that are being sought: those the Step requires, and the one an explicit selection is on. */
function sought(ctx: ActiveContext, cursor: ScenarioCursor): readonly MemberRequirement[] {
  const item = ctx.parsed.select?.[cursor.selectionIndex];
  return item && "member" in item ? [...ctx.requirements, memberRequirement(item)] : ctx.requirements;
}

/** The required destination that lies on the way to a sought member, where no destination is one itself. */
function towardMember(ctx: ActiveContext, cursor: ScenarioCursor, alternatives: readonly Candidate[]): StepAdvance {
  const { model, view, session, subject, where } = ctx;
  const { configuration, qualified } = session;
  const requirements = sought(ctx, cursor);
  const missing = objectiveOf(model, view.kernel, configuration, requirements, qualified);
  if (missing) return needs(cursor, session.key, missing, where);
  const pending = currentRequirements(model, view.kernel.representation.recognition, configuration, requirements, qualified).find((item) => !item.satisfied);
  const [first] = pending ? memberPath({ configuration, subject }, pending, memberSearch(ctx)) : [];
  const toward = first && alternatives.find((item) => candidateKey(item) === candidateKey(first));
  return toward ? moved(ctx, cursor, toward, cursor.selectionIndex) : unsupported(`Unresolved required destination of ${alternatives[0]!.edge}: concrete alternatives require further resolution`);
}

function drainStepRequirements(ctx: ActiveContext, cursor: ScenarioCursor, missing: Frontier | undefined): StepAdvance | undefined {
  const { model, view, session, requirements, where, subject } = ctx;
  const { configuration } = session;
  if (missing) return needs(cursor, session.key, missing, where);
  const pending = currentRequirements(model, view.kernel.representation.recognition, configuration, requirements, session.qualified).find((item) => !item.satisfied);
  if (!pending) return undefined;
  const [first] = memberPath({ configuration, subject }, pending, memberSearch(ctx));
  return moved(ctx, cursor, first!, cursor.selectionIndex);
}

function scopedRequirementFrontier(ctx: ActiveContext, requirements: readonly MemberRequirement[]): Frontier | undefined {
  if (!requirements.length) return undefined;
  const collections = new Set(requirements.map((item) => item.collection));
  const stays = [...ctx.session.configuration.journeys.values()].filter((stay) =>
    stay.status === "active" && collections.has(collectionOf(ctx.model.graph, stay.vertex)?.id ?? "") && inSubject(ctx.session.configuration, stay, ctx.subject));
  return arrivalInAncestry(ctx.model, ctx.session.configuration, stays, requirements) ?? objectiveOf(ctx.model, ctx.view.kernel, ctx.session.configuration, requirements, ctx.session.qualified);
}

function selectObserve(ctx: ActiveContext, cursor: ScenarioCursor, item: ObserveSelection, index: number): StepAdvance {
  const { model, session, subject, where, provenance } = ctx;
  const matches = observableLeaves(session.configuration).filter((leaf) =>
    leaf.vertex === item.observe && (item.journey === undefined || leaf.journey === item.journey) && inSubject(session.configuration, leaf, subject));
  if (!matches.length) unsupported(`Observe selection ${item.observe} is not an active State in ${where}`);
  if (matches.length > 1) unsupported(`Ambiguous observe selection ${item.observe} in ${where}`);
  const leaf = matches[0]!;
  const stay = Object.freeze({ session: session.key, occurrence: leaf.id, vertex: leaf.vertex, vertexOccurrence: leaf.vertexOccurrence });
  return proposes({ ...cursor, selectionIndex: index + 1 }, { observe: stay, provenance });
}

function selectMember(ctx: ActiveContext, cursor: ScenarioCursor, item: MemberSelection, index: number): StepAdvance | undefined {
  const { model, view, session, subject, where, requirements } = ctx;
  const { configuration } = session;
  const stays = [...configuration.journeys.values()].filter((stay) =>
    stay.status === "active" && collectionOf(model.graph, stay.vertex)?.id === item.member.collection && inSubject(configuration, stay, subject));
  if (!stays.length) unsupported(`Member objective ${item.member.collection} is not active in ${where}`);
  const combined = [...requirements, memberRequirement(item)];
  const missingArrival = arrivalInAncestry(model, configuration, stays, combined);
  if (missingArrival) return needs(cursor, session.key, missingArrival, where);
  const objectives = currentRequirements(model, view.kernel.representation.recognition, configuration, combined, session.qualified).filter((entry) => stays.some((stay) => stay.id === entry.source.id));
  const unknown = objectives.find((entry) => entry.status === "unknown" && !entry.satisfied);
  if (unknown) return needs(cursor, session.key, { kind: "objective", collection: item.member.collection, scope: scopeOf(configuration, unknown.source), locators: locatorsOf(model, item.member.collection, combined) }, where);
  const pending = objectives.find((entry) => !entry.satisfied);
  if (!pending) return undefined;
  const [first, ...rest] = memberPath({ configuration, subject }, pending, memberSearch(ctx));
  // A further hop keeps the selection: what it is reached through is read again from the member just reached.
  return moved(ctx, cursor, first!, rest.length ? index : index + 1);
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
  const held = ctx.view.kernel.candidates(ctx.session.configuration).filter((candidate) => (withinSubject(ctx.session.configuration, candidate, ctx.subject) || inSubject(ctx.session.configuration, journeyOccurrence(ctx.session.configuration, candidate.source), ctx.subject)) && matchesMove(ctx.model, ctx.session.configuration, candidate, item));
  if (held.length) unsupported(`Selection in ${ctx.where} is held: ${sortedEdges(held).join(", ")}`);
  return unsupported(`Selection in ${ctx.where} is not offered: ${describeSelection(item)}`);
}

function selectMove(ctx: ActiveContext, cursor: ScenarioCursor, item: MoveSelection, index: number): StepAdvance {
  const { model, view, session, subject, requirements, where } = ctx;
  const { configuration } = session;
  const candidates = stepCandidates(configuration, ctx.permitted, subject);
  const matched = candidates.filter((candidate) => matchesMove(model, configuration, candidate, item));
  const missing = arrivalInAncestry(model, configuration, matched.map((candidate) => journeyOccurrence(configuration, candidate.source)), requirements);
  if (missing) return needs(cursor, session.key, missing, where);
  const asked = unjudged(ctx, cursor, candidates, matched);
  if (asked) return asked;
  const judged = judge(ctx, configuration, candidates, matched);
  const matchedKeys = new Set(matched.map(candidateKey));
  const eligible = undecided(model, view.kernel, configuration, judged.eligible.map((entry) => entry.candidate).filter((candidate) => matchedKeys.has(candidateKey(candidate))), requirements);
  if (eligible.length === 1) return pickSingle(ctx, cursor, eligible[0]!, index + 1);
  if (eligible.length > 1) unsupported(`Ambiguous selection in ${where}: ${sortedEdges(eligible).join(", ")}`);
  return failUnmatchedMove(ctx, item, judged, matchedKeys);
}

function selectExplicit(ctx: ActiveContext, cursor: ScenarioCursor): StepAdvance {
  const items = ctx.parsed.select!;
  let index = cursor.selectionIndex;
  while (index < items.length) {
    const item = items[index]!;
    if (item.step !== undefined && item.step !== ctx.step.step) {
      if (!ctx.remaining.some((later) => later.step === item.step)) {
        unsupported(`Selection targets Step ${item.step}, which is not remaining after ${ctx.where}`);
      }
      return advanceStep(ctx, cursor, "completed", index);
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
  return advanceStep(ctx, cursor, "completed", index);
}

/**
 * Temporary Checkpoint 1–4 compatibility for single-path linear Scenarios without `resolver.options.select` (keeps
 * committed example materialisations with `resolver: null` valid until Checkpoint 5 refreshes generated documents).
 * Takes a move only when one eligible candidate exists; fails closed on branches with no progression/scheduling state.
 */
function selectUnambiguous(ctx: ActiveContext, cursor: ScenarioCursor): StepAdvance {
  const { configuration } = ctx.session;
  const offered = undecided(ctx.model, ctx.view.kernel, configuration, stepCandidates(configuration, ctx.permitted, ctx.subject), ctx.requirements);
  const missing = arrivalInAncestry(ctx.model, configuration, offered.map((candidate) => journeyOccurrence(configuration, candidate.source)), ctx.requirements);
  if (missing) return needs(cursor, ctx.session.key, missing, ctx.where);
  const asked = unjudged(ctx, cursor, offered);
  if (asked) return asked;
  const judged = judge(ctx, configuration, offered);
  const possible = [...judged.eligible.map((entry) => entry.candidate), ...judged.unresolved.map((entry) => entry.candidate)];
  if (!possible.length) return advanceStep(ctx, cursor, "completed", cursor.selectionIndex);
  if (possible.length > 1) unsupported(`Ambiguous selection in ${ctx.where}: ${sortedEdges(possible).join(", ")}; specify resolver.options.select to choose`);
  const unresolved = judged.unresolved[0];
  if (unresolved) unsupported(`Blocked at ${sourceLabel(configuration, unresolved.candidate.source)}: ${unresolved.candidate.edge}: ${unresolved.reason}`);
  return pickSingle(ctx, cursor, possible[0]!, cursor.selectionIndex);
}

function stepActive(ctx: ActiveContext, cursor: ScenarioCursor): StepAdvance {
  const required = consumeRequired(ctx, cursor);
  if (required) return required;
  if (!isCurrent(ctx.session.configuration, ctx.subject)) return advanceStep(ctx, cursor, "exit", cursor.selectionIndex);
  const requirement = drainStepRequirements(ctx, cursor, scopedRequirementFrontier(ctx, ctx.requirements));
  if (requirement) return requirement;
  return ctx.parsed.select !== undefined ? selectExplicit(ctx, cursor) : selectUnambiguous(ctx, cursor);
}

/** Arrives at the verifier's next Step: at a fresh occurrence of its subject, or else by opening it. */
function enterStep(model: UjgModel, view: SemanticView, progress: ScenarioProjection, cursor: ScenarioCursor): Selection<ScenarioCursor> {
  const step = progress.steps[progress.nextStepIndex]!;
  const where = step.scenarioPath.join(" > ");
  const provenance = stepProvenance(step);
  const { current, fresh } = subjectArrivals(view.sessions.values(), step.subject, (session) => progress.sessions.get(sessionId(session.key))?.experienced);
  if (fresh.length > 1) unsupported(`${where}: ${step.subject} is current in several places; arrival is ambiguous`);
  if (fresh.length === 1) {
    return proposes(cursor, { arrive: { session: fresh[0]!.session.key, subject: step.subject }, provenance });
  }
  if (current.length) unsupported(`${where}: ${step.subject} is a retained occurrence already experienced (${current[0]!.occurrence}); experiencing it again as a new Step is not supported`);
  const open = rootFor(model, step.subject);
  const configuration = view.kernel.open(open);
  const subjects = compositeOccurrences(configuration, step.subject);
  if (subjects.length !== 1) unsupported(`${where}: opening ${open.entry} makes ${step.subject} current ${subjects.length} times`);
  const assignment = assignmentFor(model, configuration, subjects[0]!.children, step.subject);
  const key: SessionKey = { personaId: assignment.personaId, touchpointId: assignment.touchpointId };
  if (view.sessions.has(sessionId(key))) unsupported(`${where}: ${step.subject} is not current in the session of ${key.personaId} on ${key.touchpointId}; entering it again independently is not supported`);
  return proposes(cursor, { open: { ...open, session: key }, provenance });
}

/** Step-level selector for the Scenario of the compiler-built `authority`, with validated `parsed` options. */
export function scenarioSelector(model: UjgModel, parsed: ParsedScenarioOptions, authority: ScenarioAuthority): Selector<ScenarioCursor> {
  const { scenario } = authority;
  const fixtures = authority.members ?? parsed.members;
  return Object.freeze({
    name: "scenario",
    initialContext: () => initialCursor,
    select(view: SemanticView, context: ScenarioCursor) {
      // The driver projects the verifier's progress wherever it holds Scenario authority, which is where this selector runs.
      const progress = view.scenario!;
      let cursor = context;
      for (;;) {
        if (cursor.endpoints.length === progress.nextStepIndex) {
          if (progress.nextStepIndex < progress.steps.length) return enterStep(model, view, progress, cursor);
          if (parsed.select && cursor.selectionIndex < parsed.select.length) {
            unsupported(`Unconsumed selection after Scenario ${scenario} completed: ${describeSelection(parsed.select[cursor.selectionIndex]!)}`);
          }
          return ends(cursor, { evidence: { endpoints: cursor.endpoints } });
        }
        const [id, { step, subjectOccurrence, context: conditionContext }] = currentStepSession(progress.steps, progress.nextStepIndex, progress.sessions)!;
        const session = view.sessions.get(id)!;
        const active: ActiveContext = {
          model, view, step, remaining: progress.steps.slice(progress.nextStepIndex), where: step.scenarioPath.join(" > "), provenance: stepProvenance(step),
          session, permitted: view.kernel.permittedMoves(session.configuration), subject: subjectOccurrence, conditionContext,
          requirements: stepRequirements(model, step, fixtures), parsed
        };
        const outcome = stepActive(active, cursor);
        if (!("advanced" in outcome)) return outcome;
        cursor = outcome.advanced;
      }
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

/** The one eligible destination of a required continuation, or the one of several that the requirements pick. */
function selectRequired(model: UjgModel, kernel: KernelView, configuration: Configuration, eligible: readonly Candidate[], requirements: readonly MemberRequirement[]): Candidate | undefined {
  const [chosen, ...others] = eligible.length === 1 ? eligible : qualifyingDestinations(model, kernel, configuration, eligible, requirements);
  if (!chosen || others.length) return undefined;
  if (!chosen.resolvable && chosen.unknown === undefined) unsupported(`Required ${chosen.edge} at ${journeyOccurrence(configuration, chosen.source).journey} (${chosen.source}) is not supported: ${chosen.reason}`);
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
