// The built-in Scenario resolution. For each expanded Step it arrives at the subject, then resolves one intended
// relationship at a time: a required exit continuation, a member the Step asks for, or what the selection names. What a
// relationship lacks is asked for where it is needed, and the relationship is then decided again over what was read.
// Every movement is authorized against the Step's subject and Conditions before it is applied, and only what it
// establishes is carried to the next one.
import type { JourneySourceReferences } from "@journey-mesh/execution-model";

import { unsupported } from "../errors.js";
import { candidateKey } from "../graph/candidates.js";
import { compositeOccurrences, journeyOccurrence, withinScope, type Configuration, type JourneyOccurrence, type OccurrenceId } from "../graph/configuration.js";
import { observableLeaves } from "../graph/invocation.js";
import { collectionOf, holdersOf } from "../graph/model.js";
import { scopeOf } from "../graph/position.js";
import { maxDepth, type OpenRef } from "../graph/scope.js";
import type { UjgModel } from "../model/model.js";
import { eligibilityOf, type ConditionContext, type EligibilityResult } from "../modules/condition.js";
import type { Id } from "../modules/core.js";
import type { ExperienceStep } from "../modules/scenario.js";
import { assignmentFor } from "../surface/assignment.js";
import { inSubject, stepCandidates, stepEligibility, stepProvenance, stepRequirements, subjectAfter, subjectArrivals, withinSubject, type ScenarioAuthority } from "./authority.js";
import { conditionContextFor, formatPremises } from "./conditions.js";
import { describeConditionExcluded } from "./evidence.js";
import { stepLimit, type Experience } from "./experience.js";
import { arrivalInAncestry, guardFrontier, locatorsOf, movementFrontier, objectiveOf, type ConcreteFrontier, type Frontier } from "./frontier.js";
import type { Candidate, KernelView } from "./kernel.js";
import { assertMemberProgress, currentRequirements, memberPath, qualificationKey, qualifyingDestinations, witnessedRequirements, type MemberRequirement, type MemberSearch, type Met } from "./members.js";
import { sessionId, type PlannedEvidence, type SessionKey } from "./resolver.js";
import type { MemberSelection, MoveSelection, ObserveSelection, ParsedScenarioOptions, SelectionItem } from "./scenario-options.js";
import type { ResolvedMove } from "./walk.js";

export const defaultMaxMoves = 256;
const maxConfigurations = 4096;

/** What the resolution cannot go on without, and what it reports if nothing answers. */
export type Need = Readonly<{ gap: ConcreteFrontier; evidence?: PlannedEvidence }>;
export type Resolution = Generator<Need, PlannedEvidence, void>;

/** Why the work of a Step ended: its subject was left, or its selections completed. */
type Endpoint = "exit" | "completed";

/** A session's place in the Scenario: the Step it was last in, and what its arrivals there established. */
type Stay = Readonly<{
  step: ExperienceStep;
  context: ConditionContext;
  provenance: JourneySourceReferences;
  experienced: Set<OccurrenceId>;
  /** The member requirements and ObservableConditions of this Step that a stay has met. */
  witnessed: Set<Id>;
  /** The requirements that stays of the session met when their members were established. */
  met: Set<string>;
}> & { subject: OccurrenceId };

/** What one relationship of the Step under way is resolved from. */
type Context = Readonly<{
  model: UjgModel;
  kernel: KernelView;
  parsed: ParsedScenarioOptions;
  step: ExperienceStep;
  /** The Steps after this one. */
  remaining: readonly ExperienceStep[];
  where: string;
  configuration: Configuration;
  permitted: readonly Candidate[];
  subject: OccurrenceId;
  conditions: ConditionContext;
  requirements: readonly MemberRequirement[];
  met: Met;
}>;

/** The next relationship of a Step: what it lacks, the movement or observation that is intended, or nothing more. */
type Decision = Readonly<
  | { need: Frontier }
  | { move: Candidate; selection: number }
  | { observe: JourneyOccurrence; selection: number }
  | { ended: Endpoint; selection: number }
>;

const need = (frontier: Frontier): Decision => ({ need: frontier });
const sortedEdges = (candidates: readonly Candidate[]) => candidates.map((item) => item.edge).sort();
const isCurrent = (configuration: Configuration, subject: OccurrenceId) =>
  configuration.composites.has(subject) || configuration.journeys.get(subject)?.status === "active";

/** Eligibility of `candidates`, refusing a conflict that bears on one of those about to be taken: any of them unless narrowed. */
function judge(ctx: Pick<Context, "model" | "kernel" | "conditions">, configuration: Configuration, candidates: readonly Candidate[], chosen = candidates): EligibilityResult<Candidate> {
  const { eligibility, conflicts: [conflict] } = stepEligibility(ctx.model, ctx.kernel.representation.recognition, configuration, candidates, ctx.conditions, chosen);
  if (conflict) unsupported(conflict.message);
  return eligibility;
}

const requirementsOf = (ctx: Context, requirements = ctx.requirements) =>
  currentRequirements(ctx.model, ctx.kernel.representation.recognition, ctx.configuration, requirements, ctx.met);

function memberSearch(ctx: Context): MemberSearch<Readonly<{ configuration: Configuration; subject: OccurrenceId }>> {
  return {
    within: "the Step",
    limits: { maxDepth: defaultMaxMoves, maxConfigurations },
    moves: (point) => judge(ctx, point.configuration, stepCandidates(point.configuration, ctx.kernel.permittedMoves(point.configuration), point.subject)).eligible.map((item) => item.candidate),
    take(point, candidate) {
      const configuration = ctx.kernel.apply(point.configuration, candidate);
      return { configuration, subject: subjectAfter(configuration, candidate, point.subject) };
    }
  };
}

/** Asks for what the guards of `chosen`, and of their alternatives in a ConditionalTransitionSet, are judged over. */
function unjudged(ctx: Context, candidates: readonly Candidate[], chosen = candidates): Decision | undefined {
  const alternatives = candidates.filter((candidate) => chosen.some((item) => item === candidate
    || item.from.vertexOccurrence === candidate.from.vertexOccurrence && item.conditionSets.some((set) => candidate.conditionSets.includes(set))));
  const missing = guardFrontier(ctx.model, ctx.kernel, ctx.configuration, alternatives, ctx.requirements);
  return missing && need(missing);
}

const arrivalFor = (ctx: Context, candidates: readonly Candidate[], requirements = ctx.requirements) =>
  arrivalInAncestry(ctx.model, ctx.configuration, candidates.map((candidate) => journeyOccurrence(ctx.configuration, candidate.source)), requirements);

function consumeRequired(ctx: Context, selection: number): Decision | undefined {
  const candidates = stepCandidates(ctx.configuration, ctx.permitted, ctx.subject);
  const pending = candidates.filter((candidate) => candidate.required);
  if (!pending.length) return undefined;
  const asked = unjudged(ctx, candidates, pending);
  if (asked) return asked;
  const eligible = judge(ctx, ctx.configuration, candidates, pending).eligible.map((entry) => entry.candidate);
  if (!eligible.length) unsupported(`No eligible required exit continuation at ${journeyOccurrence(ctx.configuration, pending[0]!.source).journey}: ${pending.map((item) => item.edge).join(", ")}`);
  const required = selectRequired(ctx, eligible);
  if (!required) return towardMember(ctx, selection, eligible);
  const lacking = movementFrontier(ctx.model, ctx.requirements, required);
  return lacking ? need(lacking) : { move: required, selection };
}

/** The one eligible destination of a required continuation, or the one of several that the requirements pick. */
function selectRequired(ctx: Context, eligible: readonly Candidate[]): Candidate | undefined {
  const [chosen, ...others] = eligible.length === 1 ? eligible : qualifyingDestinations(ctx.model, ctx.kernel, ctx.configuration, eligible, ctx.requirements);
  if (!chosen || others.length) return undefined;
  if (!chosen.resolvable && chosen.unknown === undefined) unsupported(`Required ${chosen.edge} at ${journeyOccurrence(ctx.configuration, chosen.source).journey} (${chosen.source}) is not supported: ${chosen.reason}`);
  return chosen;
}

const memberRequirement = ({ member }: MemberSelection): MemberRequirement => ({ id: member.collection, collection: member.collection, locators: [member.locator] });

/** The members that are being sought: those the Step requires, and the one an explicit selection is on. */
function soughtWith(ctx: Context, selection: number): readonly MemberRequirement[] {
  const item = ctx.parsed.select?.[selection];
  return item && "member" in item ? [...ctx.requirements, memberRequirement(item)] : ctx.requirements;
}

/** The required destination that lies on the way to a sought member, where no destination is one itself. */
function towardMember(ctx: Context, selection: number, alternatives: readonly Candidate[]): Decision {
  const requirements = soughtWith(ctx, selection);
  const missing = objectiveOf(ctx.model, ctx.kernel, ctx.configuration, requirements, ctx.met);
  if (missing) return need(missing);
  const pending = requirementsOf(ctx, requirements).find((item) => !item.satisfied);
  const [first] = pending ? memberPath({ configuration: ctx.configuration, subject: ctx.subject }, pending, memberSearch(ctx)) : [];
  const toward = first && alternatives.find((item) => candidateKey(item) === candidateKey(first));
  return toward ? { move: toward, selection } : unsupported(`Unresolved required destination of ${alternatives[0]!.edge}: concrete alternatives require further resolution`);
}

/** What the Step's own requirements lack in the collections of its subject. */
function requirementFrontier(ctx: Context): Frontier | undefined {
  const { requirements } = ctx;
  if (!requirements.length) return undefined;
  const collections = new Set(requirements.map((item) => item.collection));
  const stays = [...ctx.configuration.journeys.values()].filter((stay) =>
    stay.status === "active" && collections.has(collectionOf(ctx.model.graph, stay.vertex)?.id ?? "") && inSubject(ctx.configuration, stay, ctx.subject));
  return arrivalInAncestry(ctx.model, ctx.configuration, stays, requirements) ?? objectiveOf(ctx.model, ctx.kernel, ctx.configuration, requirements, ctx.met);
}

/** The next movement towards a member the Step requires and has not met. */
function drainRequirements(ctx: Context, selection: number): Decision | undefined {
  const missing = requirementFrontier(ctx);
  if (missing) return need(missing);
  const pending = requirementsOf(ctx).find((item) => !item.satisfied);
  if (!pending) return undefined;
  const [first] = memberPath({ configuration: ctx.configuration, subject: ctx.subject }, pending, memberSearch(ctx));
  return { move: first!, selection };
}

function selectObserve(ctx: Context, item: ObserveSelection, index: number): Decision {
  const matches = observableLeaves(ctx.configuration).filter((leaf) =>
    leaf.vertex === item.observe && (item.journey === undefined || leaf.journey === item.journey) && inSubject(ctx.configuration, leaf, ctx.subject));
  if (!matches.length) unsupported(`Observe selection ${item.observe} is not an active State in ${ctx.where}`);
  if (matches.length > 1) unsupported(`Ambiguous observe selection ${item.observe} in ${ctx.where}`);
  return { observe: matches[0]!, selection: index + 1 };
}

/** The next movement towards the selected member, or nothing where the selection is met already. */
function selectMember(ctx: Context, item: MemberSelection, index: number): Decision | undefined {
  const { model, configuration, subject } = ctx;
  const stays = [...configuration.journeys.values()].filter((stay) =>
    stay.status === "active" && collectionOf(model.graph, stay.vertex)?.id === item.member.collection && inSubject(configuration, stay, subject));
  if (!stays.length) unsupported(`Member objective ${item.member.collection} is not active in ${ctx.where}`);
  const combined = [...ctx.requirements, memberRequirement(item)];
  const missingArrival = arrivalInAncestry(model, configuration, stays, combined);
  if (missingArrival) return need(missingArrival);
  const objectives = requirementsOf(ctx, combined).filter((entry) => stays.some((stay) => stay.id === entry.source.id));
  const unknown = objectives.find((entry) => entry.status === "unknown" && !entry.satisfied);
  if (unknown) return need({ kind: "objective", collection: item.member.collection, scope: scopeOf(configuration, unknown.source), locators: locatorsOf(model, item.member.collection, combined) });
  const pending = objectives.find((entry) => !entry.satisfied);
  if (!pending) return undefined;
  const [first, ...rest] = memberPath({ configuration, subject }, pending, memberSearch(ctx));
  // A further hop keeps the selection: what it is reached through is read again from the member just reached.
  return { move: first!, selection: rest.length ? index : index + 1 };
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

function pickSingle(ctx: Context, candidate: Candidate, selection: number): Decision {
  const lacking = movementFrontier(ctx.model, ctx.requirements, candidate);
  if (lacking) return need(lacking);
  if (!candidate.resolvable) unsupported(`Blocked at ${sourceLabel(ctx.configuration, candidate.source)}: ${candidate.edge}: ${candidate.reason ?? "unsupported movement"}`);
  return { move: candidate, selection };
}

function failUnmatchedMove(ctx: Context, item: MoveSelection, judged: EligibilityResult<Candidate>, matchedKeys: ReadonlySet<string>): never {
  const { configuration, subject } = ctx;
  const unresolved = judged.unresolved.find((entry) => matchedKeys.has(candidateKey(entry.candidate)));
  if (unresolved) unsupported(`Blocked at ${sourceLabel(configuration, unresolved.candidate.source)}: ${unresolved.candidate.edge}: ${unresolved.reason}`);
  const excluded = judged.excluded.find((entry) => matchedKeys.has(candidateKey(entry.candidate)));
  if (excluded) unsupported(`Selection in ${ctx.where} is excluded: ${excluded.candidate.edge}: ${excluded.reason}`);
  const held = ctx.kernel.candidates(configuration).filter((candidate) => (withinSubject(configuration, candidate, subject) || inSubject(configuration, journeyOccurrence(configuration, candidate.source), subject)) && matchesMove(ctx.model, configuration, candidate, item));
  if (held.length) unsupported(`Selection in ${ctx.where} is held: ${sortedEdges(held).join(", ")}`);
  return unsupported(`Selection in ${ctx.where} is not offered: ${describeSelection(item)}`);
}

/** Alternatives of one movement differing only in an unresolved EntrySelector selection or concrete destinations. */
function undecided(ctx: Context, candidates: readonly Candidate[]): readonly Candidate[] {
  const movements = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const movement = `${candidate.from.vertexOccurrence}\u0000${candidate.edge}\u0000${candidate.direction ?? ""}`;
    movements.set(movement, [...movements.get(movement) ?? [], candidate]);
  }
  return [...movements.values()].flatMap((alternatives) => {
    if (alternatives.length < 2) return alternatives;
    if (alternatives[0]!.unknown?.kind === "selection") return alternatives.slice(0, 1);
    const qualifying = qualifyingDestinations(ctx.model, ctx.kernel, ctx.configuration, alternatives, ctx.requirements);
    return qualifying.length ? qualifying : alternatives;
  });
}

function selectMove(ctx: Context, item: MoveSelection, index: number): Decision {
  const candidates = stepCandidates(ctx.configuration, ctx.permitted, ctx.subject);
  const matched = candidates.filter((candidate) => matchesMove(ctx.model, ctx.configuration, candidate, item));
  const missing = arrivalFor(ctx, matched);
  if (missing) return need(missing);
  const asked = unjudged(ctx, candidates, matched);
  if (asked) return asked;
  const judged = judge(ctx, ctx.configuration, candidates, matched);
  const matchedKeys = new Set(matched.map(candidateKey));
  const eligible = undecided(ctx, judged.eligible.map((entry) => entry.candidate).filter((candidate) => matchedKeys.has(candidateKey(candidate))));
  if (eligible.length === 1) return pickSingle(ctx, eligible[0]!, index + 1);
  if (eligible.length > 1) unsupported(`Ambiguous selection in ${ctx.where}: ${sortedEdges(eligible).join(", ")}`);
  return failUnmatchedMove(ctx, item, judged, matchedKeys);
}

function selectExplicit(ctx: Context, selection: number): Decision {
  const items = ctx.parsed.select!;
  let index = selection;
  while (index < items.length) {
    const item = items[index]!;
    if (item.step !== undefined && item.step !== ctx.step.step) {
      if (!ctx.remaining.some((later) => later.step === item.step)) unsupported(`Selection targets Step ${item.step}, which is not remaining after ${ctx.where}`);
      break;
    }
    if ("observe" in item) return selectObserve(ctx, item, index);
    if (!("member" in item)) return selectMove(ctx, item, index);
    const pending = selectMember(ctx, item, index);
    if (pending) return pending;
    index++;
  }
  return { ended: "completed", selection: index };
}

/**
 * Temporary Checkpoint 1–4 compatibility for single-path linear Scenarios without `resolver.options.select` (keeps
 * committed example materialisations with `resolver: null` valid until Checkpoint 5 refreshes generated documents).
 * Takes a move only when one eligible candidate exists; fails closed on branches with no progression/scheduling state.
 */
function selectUnambiguous(ctx: Context, selection: number): Decision {
  const offered = undecided(ctx, stepCandidates(ctx.configuration, ctx.permitted, ctx.subject));
  const missing = arrivalFor(ctx, offered);
  if (missing) return need(missing);
  const asked = unjudged(ctx, offered);
  if (asked) return asked;
  const judged = judge(ctx, ctx.configuration, offered);
  const possible = [...judged.eligible.map((entry) => entry.candidate), ...judged.unresolved.map((entry) => entry.candidate)];
  if (!possible.length) return { ended: "completed", selection };
  if (possible.length > 1) unsupported(`Ambiguous selection in ${ctx.where}: ${sortedEdges(possible).join(", ")}; specify resolver.options.select to choose`);
  const unresolved = judged.unresolved[0];
  if (unresolved) unsupported(`Blocked at ${sourceLabel(ctx.configuration, unresolved.candidate.source)}: ${unresolved.candidate.edge}: ${unresolved.reason}`);
  return pickSingle(ctx, possible[0]!, selection);
}

function decide(ctx: Context, selection: number): Decision {
  const required = consumeRequired(ctx, selection);
  if (required) return required;
  if (!isCurrent(ctx.configuration, ctx.subject)) return { ended: "exit", selection };
  const requirement = drainRequirements(ctx, selection);
  if (requirement) return requirement;
  return ctx.parsed.select !== undefined ? selectExplicit(ctx, selection) : selectUnambiguous(ctx, selection);
}

/** How a Step's subject is reached: a fresh occurrence in a session, or else the entry that opens it. */
type Arrival = Readonly<{ session: SessionKey; subject: OccurrenceId } | { session: SessionKey; open: OpenRef }>;

class Plan {
  private readonly stays = new Map<string, Stay>();
  /** The session of the Step under way. */
  private current?: string;
  private readonly witnessed = new Set<Id>();
  private readonly endpoints: string[] = [];
  private selection = 0;
  private applied = 0;
  private readonly fixtures: readonly MemberRequirement[];
  private readonly maxSteps: number;

  constructor(private readonly x: Experience, private readonly authority: ScenarioAuthority, private readonly parsed: ParsedScenarioOptions) {
    this.fixtures = authority.members ?? parsed.members;
    // An explicit selection is finite; without one, the Scenario must reach its end by itself.
    this.maxSteps = parsed.select === undefined ? defaultMaxMoves : stepLimit;
  }

  private count(): void {
    if (this.applied++ >= this.maxSteps) unsupported(`Resolver scenario: exceeds ${this.maxSteps} steps without completing`);
  }

  private stepRequirements(step: ExperienceStep): readonly MemberRequirement[] {
    return stepRequirements(this.x.model, step, this.fixtures);
  }

  /** What a session's Step asks of its collections, with the members the selection names: what may be asked of a page. */
  private soughtBy(step: ExperienceStep): readonly MemberRequirement[] {
    return [...this.stepRequirements(step), ...this.authority.selected ?? []];
  }

  /** Keeps what the stays meet now as history of each stay, and witnesses the requirements that are met in order. */
  private witness(id: string): void {
    const stay = this.stays.get(id);
    const session = this.x.sessions.get(id);
    if (!stay || !session) return;
    const { recognition } = this.x.kernel.representation;
    const { configuration } = session;
    // Each on its own: what one member meets says nothing against what another selection asks of another.
    for (const requirement of session.sought) {
      for (const { source, satisfied } of currentRequirements(this.x.model, recognition, configuration, [requirement], stay.met)) {
        if (satisfied) stay.met.add(qualificationKey(source, requirement));
      }
    }
    for (const met of witnessedRequirements(this.x.model, recognition, configuration, this.stepRequirements(stay.step), stay.met)) {
      stay.witnessed.add(met);
      this.witnessed.add(met);
    }
  }

  private *ask(gap: ConcreteFrontier, evidence?: PlannedEvidence): Generator<Need, void, void> {
    yield { gap, ...(evidence ? { evidence } : {}) };
    this.witness(sessionId(gap.session));
  }

  /** The Condition context of a Step, and the provenance that its operations carry. */
  private circumstances(step: ExperienceStep): Pick<Stay, "context" | "provenance"> {
    const context = conditionContextFor(step, this.authority.assumptions);
    const premises = formatPremises(context.assumptions);
    return { context, provenance: Object.freeze({ ...stepProvenance(step), ...(premises.length ? { conditionPremises: premises } : {}) }) };
  }

  private bind(step: ExperienceStep, id: string, subject: OccurrenceId): Stay {
    const previous = this.stays.get(id);
    return { ...this.circumstances(step), step, subject, witnessed: new Set(), experienced: previous?.experienced ?? new Set(), met: previous?.met ?? new Set() };
  }

  /** Records what the Conditions of a Step left aside among `candidates`. */
  private recordExclusions(id: string, stay: Stay, configuration: Configuration, eligibility: EligibilityResult): void {
    const where = stay.step.scenarioPath.join(" > ");
    for (const entry of eligibility.excluded) {
      this.x.exclude(id, JSON.stringify([candidateKey(entry.candidate), stay.step.scenarioPath]), describeConditionExcluded(where, configuration, entry));
    }
  }

  /** Refuses to leave the Step under way with a Condition unresolved, and records what it excluded where it stands. */
  private endStep(arriving?: string, subject?: OccurrenceId): void {
    if (this.current === undefined) return;
    const id = this.current;
    const stay = this.stays.get(id)!;
    for (const condition of stay.step.effectiveConditions) {
      if (this.x.model.observability.observableConditions.has(condition) && !stay.witnessed.has(condition)) this.x.reject(`unresolved ObservableCondition ${condition}: no qualifying member was established`);
    }
    const { configuration } = this.x.sessions.get(id)!;
    const scoped = stepCandidates(configuration, this.x.kernel.permittedMoves(configuration), stay.subject)
      .filter((item) => id !== arriving || !withinScope(configuration, item.source, subject!));
    if (!scoped.length) return;
    const { eligibility } = stepEligibility(this.x.model, this.x.kernel.representation.recognition, configuration, scoped, stay.context);
    if (eligibility.diagnostics.length) this.x.reject(eligibility.diagnostics[0]!.message);
    this.recordExclusions(id, stay, configuration, eligibility);
  }

  private enterStay(id: string, stay: Stay): void {
    stay.experienced.add(stay.subject);
    this.stays.set(id, stay);
    this.current = id;
  }

  /** Where the Step's subject is to be arrived at: at its fresh occurrence, or else by opening it. */
  private arrivalAt(step: ExperienceStep): Arrival {
    const { model } = this.x;
    const where = step.scenarioPath.join(" > ");
    const { current, fresh } = subjectArrivals(this.x.sessions.values(), step.subject, (session) => this.stays.get(sessionId(session.key))?.experienced);
    if (fresh.length > 1) unsupported(`${where}: ${step.subject} is current in several places; arrival is ambiguous`);
    if (fresh.length === 1) return { session: fresh[0]!.session.key, subject: fresh[0]!.occurrence };
    if (current.length) unsupported(`${where}: ${step.subject} is a retained occurrence already experienced (${current[0]!.occurrence}); experiencing it again as a new Step is not supported`);
    const open = rootFor(model, step.subject);
    const configuration = this.x.kernel.open(open);
    const subjects = compositeOccurrences(configuration, step.subject);
    if (subjects.length !== 1) unsupported(`${where}: opening ${open.entry} makes ${step.subject} current ${subjects.length} times`);
    const { personaId, touchpointId } = assignmentFor(model, configuration, subjects[0]!.children, step.subject);
    const key: SessionKey = { personaId, touchpointId };
    if (this.x.sessions.has(sessionId(key))) unsupported(`${where}: ${step.subject} is not current in the session of ${key.personaId} on ${key.touchpointId}; entering it again independently is not supported`);
    return { session: key, open };
  }

  private open(step: ExperienceStep, key: SessionKey, open: OpenRef): ConcreteFrontier | undefined {
    const id = sessionId(key);
    let bound: Stay | undefined;
    const owed = this.x.open(open, key, {
      provenance: this.circumstances(step).provenance, sought: this.soughtBy(step),
      accepted: (configuration) => {
        bound = this.bind(step, id, compositeOccurrences(configuration, step.subject)[0]!.id);
        this.endStep();
      }
    });
    if (owed) return owed;
    this.enterStay(id, bound!);
    this.witness(id);
    this.x.conclude();
    return undefined;
  }

  private continueAt(step: ExperienceStep, key: SessionKey, subject: OccurrenceId): ConcreteFrontier | undefined {
    const id = sessionId(key);
    this.x.assertNothingPending(`arrives at ${step.subject}`);
    const owed = this.x.flush(id);
    if (owed) return owed;
    const stay = this.bind(step, id, subject);
    this.endStep(id, subject);
    this.enterStay(id, stay);
    const session = this.x.sessions.get(id)!;
    session.sought = this.soughtBy(step);
    session.provenance = stay.provenance;
    this.witness(id);
    this.x.observeArrival(id, [subject], stay.provenance);
    return undefined;
  }

  *enter(step: ExperienceStep): Generator<Need, void, void> {
    for (;;) {
      const arrival = this.arrivalAt(step);
      const owed = "open" in arrival ? this.open(step, arrival.session, arrival.open) : this.continueAt(step, arrival.session, arrival.subject);
      if (!owed) break;
      yield* this.ask(owed);
    }
    this.count();
  }

  private context(remaining: readonly ExperienceStep[], stay: Stay, configuration: Configuration): Context {
    const { step } = stay;
    return {
      model: this.x.model, kernel: this.x.kernel, parsed: this.parsed, step, remaining, where: step.scenarioPath.join(" > "), configuration,
      permitted: this.x.kernel.permittedMoves(configuration), subject: stay.subject, conditions: stay.context, requirements: this.stepRequirements(step), met: stay.met
    };
  }

  /** Authorizes a movement of the Step's subject under its Conditions, and applies it. */
  private move(id: string, candidate: Candidate): ConcreteFrontier | undefined {
    const stay = this.stays.get(id)!;
    const { configuration: before } = this.x.sessions.get(id)!;
    const { model, kernel } = this.x;
    const permitted = kernel.permittedMoves(before);
    // A conflict among transitions that are no alternative of this one is judged where the Step stops.
    const { eligibility, conflicts: [conflict] } = stepEligibility(model, kernel.representation.recognition, before, stepCandidates(before, permitted, stay.subject), stay.context, [candidate]);
    if (conflict) this.x.reject(conflict.message);
    const classified = eligibilityOf(eligibility, candidate);
    if (classified?.status !== "eligible") return this.x.reject(`${candidate.edge} is not eligible under Scenario Conditions`);
    if (!candidate.supported) unsupported(`Blocked at ${journeyOccurrence(before, candidate.source).journey} (${candidate.source}): ${candidate.edge}: ${candidate.reason}`);
    this.witness(id);
    const owed = this.x.move(id, candidate, {
      provenance: stay.provenance, basis: classified.basis, reportedAs: stay.step.step,
      classification: { permittedKeys: new Set(permitted.map(candidateKey)), eligibility },
      performed: (resolved) => this.performed(id, stay, resolved, eligibility)
    });
    if (owed) return owed;
    this.witness(id);
    this.x.conclude();
    return undefined;
  }

  /** The Step's subject follows the movement, and the member it asks for has to be on the way. */
  private performed(id: string, stay: Stay, { candidate, before, after }: ResolvedMove, eligibility: EligibilityResult): void {
    this.recordExclusions(id, stay, before, eligibility);
    assertMemberProgress(this.x.model, this.x.kernel.representation.recognition, before, after, this.stepRequirements(stay.step), stay.met);
    stay.subject = subjectAfter(after, candidate, stay.subject);
    stay.experienced.add(stay.subject);
  }

  private observe(id: string, leaf: JourneyOccurrence): ConcreteFrontier | undefined {
    this.x.assertNoRequired(`observes ${leaf.vertex}`);
    this.witness(id);
    return this.x.observeStay(id, leaf, this.stays.get(id)!.provenance);
  }

  /** Resolves the Step under way, one relationship at a time, until nothing more of it is intended. */
  *work(remaining: readonly ExperienceStep[]): Generator<Need, void, void> {
    const id = this.current!;
    for (;;) {
      const stay = this.stays.get(id)!;
      const session = this.x.sessions.get(id)!;
      const ctx = this.context(remaining, stay, session.configuration);
      const next = decide(ctx, this.selection);
      if ("ended" in next) {
        this.selection = next.selection;
        this.endpoints.push(`${ctx.where}: ${next.ended}`);
        return;
      }
      if ("need" in next) {
        yield* this.ask({ session: session.key, ...next.need }, { endpoints: [...this.endpoints, `${ctx.where}: frontier`] });
        continue;
      }
      const owed = "move" in next ? this.move(id, next.move) : this.observe(id, next.observe);
      if (owed) {
        yield* this.ask(owed);
        continue;
      }
      this.selection = next.selection;
      this.count();
    }
  }

  /** What the end of the Scenario still has to hold: no selection left, no obligation, and every requirement witnessed. */
  *finish(): Resolution {
    const { scenario, members = [] } = this.authority;
    const left = this.parsed.select?.[this.selection];
    if (left) unsupported(`Unconsumed selection after Scenario ${scenario} completed: ${describeSelection(left)}`);
    const evidence = { endpoints: this.endpoints };
    for (;;) {
      const owed = this.x.end();
      if (!owed) break;
      yield* this.ask(owed, evidence);
    }
    for (const id of this.x.sessions.keys()) this.witness(id);
    this.endStep();
    for (const requirement of members) if (!this.witnessed.has(requirement.id)) this.x.reject(`unreachable fixture member requirement ${requirement.id}`);
    return evidence;
  }
}

/** Resolves the Scenario of the compiler-built `authority` into `x`, with validated `parsed` options. */
export function* resolveScenario(x: Experience, authority: ScenarioAuthority, parsed: ParsedScenarioOptions): Resolution {
  const plan = new Plan(x, authority, parsed);
  x.proposal = authority.scenario;
  for (const [index, step] of authority.steps.entries()) {
    yield* plan.enter(step);
    yield* plan.work(authority.steps.slice(index + 1));
  }
  return yield* plan.finish();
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
