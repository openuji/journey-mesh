// The semantic kernel: structural discovery, Graph authorization, the shared lifecycle calculation, the binding's
// restrictions, movement precedence, application, footprints, observable leaves and lowering-instruction projection.
// It holds no path policy.
import { UjgCompileError, unsupported } from "../document.js";
import type { Id, UjgModel } from "../model/model.js";
import { candidateKey, compareCandidates, type Candidate, type CandidateBuckets, type CandidateFamily, type ExecutableMoveRule, type MoveInstruction, type MoveRule, type ScopeConstraint } from "./candidates.js";
import { bindingOf, realize, type Layout } from "./concrete.js";
import { allocationOrder, ancestry, containment, currentLeaves, invokingSource, nestedIn, type Configuration, type JourneyOccurrence, type OccurrenceId } from "./configuration.js";
import { withExitContinuations, type Footprint } from "./footprint.js";
import { applyLifecycle, calculate, type Lifecycle } from "./lifecycle.js";
import { unauthorized, type Movement, type Situation } from "./movement.js";
import { localRules } from "./rules/local.js";
import { compositionRule } from "./rules/composition.js";
import { invocationRule } from "./rules/invocation.js";
import { outgoingRule } from "./rules/outgoing.js";
import { childEntry, openConfiguration, type OpenPosition, type OpenRef } from "./scope.js";
import { movementWitness, type Witness } from "./witness.js";
import { completingExit, type ResolvedMove } from "./walk.js";

export const defaultRules: readonly MoveRule[] = Object.freeze([
  ...localRules, compositionRule, invocationRule, outgoingRule
]);

/** Why a configuration cannot cleanly end, open or arrive yet: a pending required movement or an active invocation. */
export type CompletionBlocker =
  | Readonly<{ kind: "required"; candidate: Candidate; description: string }>
  | Readonly<{ kind: "constraint"; scope: OccurrenceId; description: string }>;

/** Why a movement cannot currently be applied to a configuration. */
export type MoveDenial =
  | Readonly<{ kind: "not-offered"; reason: string }>
  | Readonly<{ kind: "constraint"; scope: OccurrenceId; description: string }>
  | Readonly<{ kind: "unsupported"; reason: string }>
  | Readonly<{ kind: "required"; candidate: Candidate; description: string }>;

export type { OpenPosition, OpenRef } from "./scope.js";

/** The kernel as resolvers see it: Graph discovery and legal movement over configurations. */
export type KernelView = Readonly<{
  open(open: OpenRef, position?: OpenPosition): Configuration;
  candidates(configuration: Configuration): readonly Candidate[];
  permittedMoves(configuration: Configuration): readonly Candidate[];
  completionBlocker(configuration: Configuration): CompletionBlocker | undefined;
  footprint(configuration: Configuration, candidate: Candidate): Footprint;
  apply(configuration: Configuration, candidate: Candidate): Configuration;
}>;

/** Internal compiler/replay kernel contract: adds authoritative observations, denial diagnostics and lowering instructions. */
export type SemanticKernel = KernelView & Readonly<{
  observableLeaves(configuration: Configuration): readonly JourneyOccurrence[];
  denialFor(configuration: Configuration, candidate: Candidate): MoveDenial | undefined;
  instruction(configuration: Configuration, candidate: Candidate, outcome?: Pick<ResolvedMove, "after" | "invocationReturn">): MoveInstruction & { inspection?: Witness };
}>;

type Evaluation = Readonly<{
  offered: readonly Candidate[];
  permitted: readonly Candidate[];
  denials: ReadonlyMap<string, MoveDenial>;
  /** The calculation of every offered candidate an executable rule offers, by `candidateKey`; application consumes it. */
  lifecycles: ReadonlyMap<string, Lifecycle>;
  blocker?: CompletionBlocker;
}>;

type MoveCheck = Readonly<{ ok: true; candidate: Candidate }> | Readonly<{ ok: false; denial: MoveDenial }>;

const collectConstraints = (rules: readonly MoveRule[], configuration: Configuration): readonly ScopeConstraint[] =>
  rules.flatMap((rule) => rule.constraints?.(configuration) ?? []);

/** Occurrences active constraints hold in one way, each with a constraint that holds it. */
type Held = ReadonlyMap<OccurrenceId, ScopeConstraint>;

const heldBy = (constraints: readonly ScopeConstraint[], how: "suspended" | "retained"): Held =>
  new Map(constraints.flatMap((constraint) => constraint[how].map((id) => [id, constraint] as const)));

/** One discovery pass. Each family fills only installed rules' buckets. Suspended stays cannot offer candidates. */
function offersByRule(model: UjgModel, configuration: Configuration, rules: readonly MoveRule[], suspended: Held) {
  const families = new Map<CandidateFamily, CandidateBuckets>();
  function shared(source: CandidateFamily): CandidateBuckets {
    let offers = families.get(source);
    if (!offers) {
      offers = {};
      for (const peer of rules) if (peer.candidates === source) offers[peer.rule] = [];
      source.discover(model, configuration, offers);
      families.set(source, offers);
    }
    return offers;
  }
  const binding = bindingOf(configuration);
  if (binding && binding.model !== model) throw new Error("Concrete configuration belongs to a different Graph");
  return (rule: MoveRule) => {
    const candidates = typeof rule.candidates === "function" ? rule.candidates(model, configuration) : shared(rule.candidates)[rule.rule]!;
    const active = suspended.size ? candidates.filter(candidate => !suspended.has(candidate.sourceVertex)) : candidates;
    return binding ? active.flatMap(candidate => binding.offers(configuration, candidate)) : active;
  };
}

/** The offered candidate a caller's candidate identifies: nothing but its identity is taken from the caller. */
function identified(offered: readonly Candidate[], requested: Candidate): Candidate | undefined {
  const key = candidateKey(requested);
  return offered.find((item) => candidateKey(item) === key);
}

const notOffered = ({ edge }: Candidate) => `Candidate ${edge} is not offered by the current configuration`;

const at = ({ candidate }: Situation) => `${candidate.edge} at ${candidate.source}`;

/**
 * The authorized calculation of a candidate. A rule whose intent the Graph does not ground, or that supports a
 * candidate it cannot perform, is a binding defect and fails every question about it.
 */
function lifecycleOf(rule: ExecutableMoveRule, situation: Situation): Lifecycle {
  const movement = rule.movement(situation.model, situation.before, situation.candidate);
  const defect = movement && unauthorized(situation, movement);
  if (defect) throw new Error(defect);
  const lifecycle = calculate(situation, movement);
  if (situation.candidate.supported && !lifecycle.change) throw new Error(`${at(situation)}: a supported candidate has no executable movement`);
  return lifecycle;
}

/** A departure enters a fresh root occurrence, or re-enters the root Journey it left. */
function occupiesDestination(situation: Situation, { movement, departed }: Lifecycle): string | undefined {
  if (movement?.kind !== "depart") return undefined;
  const destination = situation.model.entries.get(movement.entry!)!.journey;
  const reentered = departed.filter(({ root }) => root.parentScope === undefined).map(({ root }) => root.id);
  const existing = [...situation.before.journeys.values()].find((item) => item.journey === destination && !reentered.includes(item.id));
  return existing && `${at(situation)}: ${destination} already has occurrence ${existing.id}; only a fresh root occurrence or re-entry of the departed root Journey is supported`;
}

/** A suspended stay is neither changed nor left, unless the movement cancels what suspends it. */
function leavesSuspendedSource({ before }: Situation, { writes, cancelled }: Lifecycle, suspended: Held): string | undefined {
  for (const id of writes) {
    const vertex = before.journeys.get(id)?.vertexOccurrence;
    const blocker = vertex === undefined ? undefined : suspended.get(vertex);
    if (blocker && !cancelled.some((invoked) => invoked.id === blocker.scope)) return `leaving suspended source ${id} while ${blocker.description} is active is not supported`;
  }
  return undefined;
}

/**
 * Why an active invocation keeps this binding from performing a calculated movement, if one does. A retained
 * CompositeState's own movements are held by Graph itself: that denies permission and says nothing about support.
 * Each invocation holds only its own source, so a departure that leaves the source of an invocation it does not cancel
 * is deferred, whichever branch the other invocation belongs to.
 */
function deferral(situation: Situation, lifecycle: Lifecycle, suspended: Held, retained: Held): string | undefined {
  if (retained.has(situation.candidate.sourceVertex)) return undefined;
  return leavesSuspendedSource(situation, lifecycle, suspended);
}

/** `withheld` marks a movement that an active invocation keeps from being performed: it is not permitted meanwhile. */
type Assessed = Readonly<{ key: string; candidate: Candidate; lifecycle?: Lifecycle; withheld?: boolean }>;

/** An offered candidate with its calculation, unsupported where a restriction of this binding applies. */
function assess(rule: MoveRule, situation: Situation, suspended: Held, retained: Held): Assessed {
  const { candidate } = situation;
  const key = candidateKey(candidate);
  if (!rule.executable) {
    if (candidate.supported) throw new Error(`Discovery-only rule ${rule.rule} offered a supported candidate`);
    return { key, candidate };
  }
  const lifecycle = lifecycleOf(rule, situation);
  if (!candidate.supported) return { key, candidate, lifecycle };
  const deferred = deferral(situation, lifecycle, suspended, retained);
  const reason = occupiesDestination(situation, lifecycle) ?? deferred;
  if (reason === undefined) return { key, candidate, lifecycle };
  return { key, candidate: { ...candidate, supported: false, reason }, lifecycle, withheld: deferred !== undefined };
}

const requiredDescription = (candidate: Candidate) => `the required exit continuation ${candidate.edge}`;

/**
 * The pending required exit continuations among the available movements, all at one source. A continuation is taken as
 * soon as it is available, so continuations pend at two sources only when ending an invocation releases several retained
 * CompositeStates at once: a CompositeState several invocations retain is released by the last of them. Those would need
 * an order this binding does not define.
 */
function pendingRequired(available: readonly Candidate[]): readonly Candidate[] {
  const required = available.filter((candidate) => candidate.required);
  const sources = [...new Set(required.map((candidate) => candidate.source))];
  if (sources.length > 1) unsupported(`Required exit continuations are pending at several sources (${sources.join(", ")}); they have no defined order`);
  return required;
}

const unsupportedDenial = ({ reason }: Candidate): MoveDenial => Object.freeze({ kind: "unsupported", reason: reason ?? "unsupported movement" });

/**
 * Why an active invocation keeps a candidate from being available now. Graph forbids a retained CompositeState its parent
 * movements, an exit continuation included, which stays offered until released; anything else is a binding deferral.
 */
function unavailable({ candidate, withheld }: Assessed, retained: Held): MoveDenial | undefined {
  const by = retained.get(candidate.sourceVertex);
  if (by) return Object.freeze({ kind: "constraint", scope: by.scope, description: by.description });
  return withheld ? unsupportedDenial(candidate) : undefined;
}

/** Authoritative denial map for every offered candidate, preserving precedence: active invocation, then support, then required continuation. */
function denialsOf(
  assessed: readonly Assessed[],
  unavailableDenials: ReadonlyMap<string, MoveDenial>,
  requiredKeys: ReadonlySet<string>,
  pendingRequired: Candidate | undefined
): ReadonlyMap<string, MoveDenial> {
  const denials = new Map<string, MoveDenial>();
  for (const { candidate, key } of assessed) {
    const held = unavailableDenials.get(key);
    if (held) {
      denials.set(key, held);
    } else if (!candidate.supported) {
      denials.set(key, unsupportedDenial(candidate));
    } else if (pendingRequired && !requiredKeys.has(key)) {
      denials.set(key, Object.freeze({ kind: "required", candidate: pendingRequired, description: requiredDescription(pendingRequired) }));
    }
  }
  return denials;
}

/**
 * What keeps a configuration from ending: a required continuation, else an active invocation that has to complete. The
 * latest allocated one is a representative: it names one unfinished obligation and orders nothing, since independent
 * invocations complete in any order and the configuration ends only when every one has.
 */
function blockerOf(required: Candidate | undefined, constraints: readonly ScopeConstraint[]): CompletionBlocker | undefined {
  if (required) return Object.freeze({ kind: "required", candidate: required, description: requiredDescription(required) });
  if (!constraints.length) return undefined;
  const { scope, description } = constraints.reduce((found, next) => (allocationOrder(next.scope) > allocationOrder(found.scope) ? next : found));
  return Object.freeze({ kind: "constraint", scope, description });
}

/** Single authoritative evaluation of candidates, invocation constraints, required precedence, denials and completion blocker. */
function evaluate(model: UjgModel, configuration: Configuration, rules: readonly MoveRule[]): Evaluation {
  const constraints = collectConstraints(rules, configuration);
  const suspended = heldBy(constraints, "suspended");
  const retained = heldBy(constraints, "retained");
  const discover = offersByRule(model, configuration, rules, suspended);
  const assessed: Assessed[] = [];
  for (const rule of rules) {
    for (const candidate of discover(rule)) {
      assessed.push(assess(rule, { model, before: configuration, candidate }, suspended, retained));
    }
  }
  assessed.sort((left, right) => compareCandidates(left.candidate, right.candidate));
  const offered = Object.freeze(assessed.map(({ candidate }) => Object.freeze(candidate)));
  const lifecycles = new Map<string, Lifecycle>();
  const held = new Map<string, MoveDenial>();
  for (const item of assessed) {
    if (item.lifecycle) lifecycles.set(item.key, item.lifecycle);
    const denial = unavailable(item, retained);
    if (denial) held.set(item.key, denial);
  }
  const available = assessed.filter(item => !held.has(item.key)).map(item => item.candidate);
  const required = pendingRequired(available);
  const permitted = Object.freeze(required.length ? required : available);
  const denials = denialsOf(assessed, held, new Set(required.map(candidateKey)), required[0]);
  const blocker = blockerOf(required[0], constraints);
  return { offered, permitted, denials, lifecycles, ...(blocker ? { blocker } : {}) };
}

const invocationName = (invoked: JourneyOccurrence) => `invocation ${invoked.invokedFrom!.edge} (${invoked.id})`;

const sameRetainedSource = (suspended: JourneyOccurrence, after: JourneyOccurrence | undefined) =>
  after?.journey === suspended.journey && after.vertexOccurrence === suspended.vertexOccurrence && after.status === "active";

/** Whether `after` still holds every CompositeState around `source`, each current in the Journey that owns it. */
const keepsRetainedScope = (before: Configuration, after: Configuration, source: JourneyOccurrence) =>
  containment(before, source.id).flatMap((item) => item.parentScope ?? []).every((id) => {
    const { composite, parentJourney } = before.composites.get(id)!;
    return after.composites.get(id)?.composite === composite && (parentJourney === undefined || after.journeys.get(parentJourney)?.vertexOccurrence === id);
  });

const sameInvocation = (invoked: JourneyOccurrence, after: JourneyOccurrence) =>
  after.journey === invoked.journey && after.status === "active"
    && after.invokedFrom?.edge === invoked.invokedFrom!.edge && after.invokedFrom?.source === invoked.invokedFrom!.source;

/** The root scope an occurrence lies in: its outermost containing Journey, or its unowned root CompositeState. */
function rootOf(configuration: Configuration, id: OccurrenceId): OccurrenceId {
  const root = containment(configuration, id).at(-1)!;
  return root.parentScope ?? root.id;
}

/**
 * The departure a movement makes, if the Graph authorizes one: its entry, what it leaves from where it is taken upward,
 * through containment and through each retained source, and the invocations that cancels. Nothing calculated from the
 * movement is consulted.
 */
function departureOf(situation: Situation, movement: Movement) {
  if (movement.kind !== "depart" || unauthorized(situation, movement)) return undefined;
  const leaving = ancestry(situation.before, movement.occurrence);
  return { entry: movement.entry!, leaving, cancelled: leaving.filter((item) => item.invokedFrom) };
}
type Departure = NonNullable<ReturnType<typeof departureOf>>;

/**
 * Whether the occurrence's current vertex holds exactly what the Graph gives it: each child of a CompositeState, linked
 * both ways, else nothing.
 */
function holdsScopeOf(model: UjgModel, configuration: Configuration, item: JourneyOccurrence): boolean {
  const vertex = model.vertices.get(item.vertex);
  const held = configuration.composites.get(item.vertexOccurrence);
  if (vertex?.kind !== "composite") return held === undefined;
  if (held?.composite !== item.vertex || held.parentJourney !== item.id) return false;
  const children = held.children.map((id) => configuration.journeys.get(id));
  return children.length === vertex.subjourneys.length
    && vertex.subjourneys.every((journey) => children.some((child) => child?.journey === journey && child.parentScope === item.vertexOccurrence));
}

/** Whether a Journey occurrence stands as activation at `entry` leaves it. */
function activatedAt(model: UjgModel, configuration: Configuration, item: JourneyOccurrence, entry: Id): boolean {
  const declared = model.entries.get(entry);
  return item.status === "active" && !item.invokedFrom && item.entry === entry
    && declared?.journey === item.journey && declared.state === item.vertex && holdsScopeOf(model, configuration, item);
}

/**
 * How a result falls short of a departure's arrival: what is new is one root occurrence activated at the declared entry,
 * with exactly the scope it opens, under identities this movement allocated.
 */
function arrivalBreach(model: UjgModel, before: Configuration, after: Configuration, entry: Id): string | undefined {
  const missed = `would not arrive at ${entry}`;
  const journeys = [...after.journeys.values()].filter((item) => !before.journeys.has(item.id));
  const destination = journeys.find((item) => item.parentScope === undefined);
  const entryOf = (item: JourneyOccurrence) => (item === destination ? entry : childEntry(model, item.journey));
  if (!destination || !journeys.every((item) => activatedAt(model, after, item, entryOf(item)))) return missed;
  const scope = nestedIn(after, destination.vertexOccurrence);
  const opened = new Set([destination.id, ...scope.journeys]);
  const composites = [...after.composites.keys()].filter((id) => !before.composites.has(id));
  if (opened.size !== journeys.length || !journeys.every((item) => opened.has(item.id)) || !composites.every((id) => scope.composites.includes(id))) return missed;
  const identities = journeys.flatMap((item) => [item.id, item.vertexOccurrence]);
  const fresh = new Set(identities).size === identities.length
    && identities.every((id) => allocationOrder(id) >= before.next && allocationOrder(id) < after.next);
  return fresh ? undefined : `would reuse an occurrence identity on arriving at ${entry}`;
}

/** Each Journey and CompositeState occurrence of `before`, with its root scope and what `after` still holds of it. */
const outcomes = (before: Configuration, after: Configuration) => [
  ...[...before.journeys.values()].map((occurrence) => ({ occurrence, root: rootOf(before, occurrence.id), kept: after.journeys.get(occurrence.id) })),
  ...[...before.composites.values()].map((occurrence) => ({
    occurrence, root: occurrence.parentJourney === undefined ? occurrence.id : rootOf(before, occurrence.parentJourney), kept: after.composites.get(occurrence.id)
  }))
];

/**
 * How a result falls short of a departure that cancels invocations: the root scope of everything it leaves goes whole,
 * everything else stays as it was, and the departure arrives at its entry.
 */
function cancellationBreach({ model, before }: Situation, after: Configuration, { entry, leaving, cancelled }: Departure): string | undefined {
  if (!cancelled.length) return undefined;
  const cancelling = `cancelling ${cancelled.map(invocationName).join(" and ")}`;
  const left = new Set(leaving.map((item) => rootOf(before, item.id)));
  for (const { occurrence, root, kept } of outcomes(before, after)) {
    if (left.has(root) && kept) return `would keep ${occurrence.id}, which ${cancelling} leaves`;
    if (!left.has(root) && kept !== occurrence) return `would change ${occurrence.id}, which ${cancelling} does not leave`;
  }
  const arrival = arrivalBreach(model, before, after, entry);
  return arrival && `${arrival} while ${cancelling}`;
}

/** How a result breaks what the Graph gives one active invocation that no departure cancels, if it does. */
function invocationBreach({ model, before, candidate }: Situation, after: Configuration, invoked: JourneyOccurrence): string | undefined {
  const name = invocationName(invoked);
  const source = invokingSource(before, invoked);
  if (!source || !sameRetainedSource(source, after.journeys.get(source.id))) return `would leave or replace the retained source ${invoked.invokedFrom!.source} of ${name} without a departure from it`;
  if (!keepsRetainedScope(before, after, source)) return `would leave a CompositeState retained by ${name} without a departure from it`;
  const kept = after.journeys.get(invoked.id);
  if (completingExit(model, before, invoked, candidate) !== undefined) return kept && `would preserve ${name} although it takes a declared Transition to one of its own JourneyExits`;
  if (!kept) return `would end ${name} without a declared Transition to one of its own JourneyExits or a departure from it`;
  return sameInvocation(invoked, kept) ? undefined : `would alter ${name}`;
}

/** Preserve the verifier's existing diagnostic while identifying a defective result to search. */
class InvocationIntegrityError extends UjgCompileError {
  override get isUnsupportedFeature() { return false; }
}

/**
 * Invocation integrity verification, run where a movement is applied, on what actually happened and independently of
 * the calculation. The movement and the Graph give each active invocation its outcome: its own Journey taking a declared
 * Transition to one of its JourneyExits completes it, and the invoked occurrence is gone while its retained source stays
 * exactly as suspended, inside the same CompositeStates; a departure from inside it cancels it, leaving that source's scope
 * too, and so on outwards; any other movement preserves both intact. `movement` is what the rule stated: it grounds a
 * cancellation only if the Graph authorizes it, and nothing calculated from it is consulted. Returns `after`.
 */
export function verifyInvocations(situation: Situation, movement: Movement, after: Configuration): Configuration {
  const { before, candidate } = situation;
  const departure = departureOf(situation, movement);
  const preserved = [...before.journeys.values()].filter((item) => item.invokedFrom && !departure?.cancelled.includes(item));
  const breach = [
    departure && cancellationBreach(situation, after, departure),
    ...preserved.map((invoked) => invocationBreach(situation, after, invoked))
  ].find(Boolean);
  if (breach) throw new InvocationIntegrityError("unsupported-feature", `${candidate.edge} at ${candidate.source} ${breach}`);
  return after;
}

function checkMove(state: Evaluation, requested: Candidate): MoveCheck {
  const canonical = identified(state.offered, requested);
  if (!canonical) return { ok: false, denial: Object.freeze({ kind: "not-offered", reason: notOffered(requested) }) };
  const denial = state.denials.get(candidateKey(canonical));
  return denial ? { ok: false, denial } : { ok: true, candidate: canonical };
}

function denialMessage(candidate: Candidate, denial: MoveDenial): string {
  if (denial.kind === "not-offered") return denial.reason;
  if (denial.kind === "constraint") return `Candidate ${candidate.edge} at ${candidate.source} is not permitted while ${denial.description} is active`;
  if (denial.kind === "unsupported") return `Candidate ${candidate.edge} is not supported: ${denial.reason}`;
  return `Candidate ${candidate.edge} at ${candidate.source} is not permitted while ${denial.description} is pending`;
}

function ruleFor(rules: readonly MoveRule[], candidate: Candidate): MoveRule {
  const rule = rules.find((item) => item.rule === candidate.rule);
  if (!rule) throw new Error(`No rule handles ${candidate.rule} candidates`);
  return rule;
}

/**
 * What a movement relies on and changes, or would schedule. It answers for the current candidate the caller's one
 * identifies, found by its own rule's discovery without a full evaluation, and refuses one the configuration does not
 * offer, as application does.
 */
function footprintOf(model: UjgModel, rules: readonly MoveRule[], configuration: Configuration, requested: Candidate): Footprint {
  const rule = ruleFor(rules, requested);
  const suspended = heldBy(collectConstraints(rules, configuration), "suspended");
  const discover = offersByRule(model, configuration, [rule], suspended);
  const candidate = identified(discover(rule), requested);
  if (!candidate) throw new Error(notOffered(requested));
  if (!rule.executable) return withExitContinuations(model, configuration, candidate, rule.footprint(model, configuration, candidate));
  const { reads, writes, scheduled } = lifecycleOf(rule, { model, before: configuration, candidate });
  return { reads, writes: new Set([...writes, ...scheduled]) };
}

/** Active non-composite leaves excluding any vertex stays suspended by active rule constraints. */
export function observableLeaves(configuration: Configuration, rules: readonly MoveRule[] = defaultRules): readonly JourneyOccurrence[] {
  const suspended = new Set(heldBy(collectConstraints(rules, configuration), "suspended").keys());
  return currentLeaves(configuration, suspended);
}

export function createKernel(model: UjgModel, rules: readonly MoveRule[] = defaultRules): SemanticKernel {
  return Object.freeze({
    open: (open: OpenRef) => openConfiguration(model, open),
    candidates: (configuration: Configuration) => evaluate(model, configuration, rules).offered,
    permittedMoves: (configuration: Configuration) => evaluate(model, configuration, rules).permitted,
    completionBlocker: (configuration: Configuration) => evaluate(model, configuration, rules).blocker,
    observableLeaves: (configuration: Configuration) => observableLeaves(configuration, rules),
    footprint: (configuration: Configuration, candidate: Candidate) => footprintOf(model, rules, configuration, candidate),
    denialFor(configuration: Configuration, candidate: Candidate) {
      const checked = checkMove(evaluate(model, configuration, rules), candidate);
      return checked.ok ? undefined : checked.denial;
    },
    apply(configuration: Configuration, candidate: Candidate) {
      const state = evaluate(model, configuration, rules);
      const checked = checkMove(state, candidate);
      if (!checked.ok) throw new Error(denialMessage(candidate, checked.denial));
      const lifecycle = state.lifecycles.get(candidateKey(checked.candidate));
      if (!lifecycle) throw new Error(`No executable rule applies ${checked.candidate.rule} candidates`);
      const situation = { model, before: configuration, candidate: checked.candidate };
      const after = applyLifecycle(configuration, lifecycle);
      const bound = bindingOf(configuration)?.apply(situation, lifecycle.movement!, after) ?? after;
      return verifyInvocations(situation, lifecycle.movement!, bound);
    },
    instruction(configuration: Configuration, candidate: Candidate, outcome?: Pick<ResolvedMove, "after" | "invocationReturn">) {
      const rule = ruleFor(rules, candidate);
      if (!rule.executable) unsupported(`${candidate.edge}: ${candidate.rule} movements have no execution instruction`);
      const instruction = rule.instruction(model, configuration, candidate);
      if (!configuration.stays && !candidate.concrete) return instruction;
      if (!outcome || !candidate.concrete) throw new Error("Concrete instructions require an applied movement");
      const movement = rule.movement(model, configuration, candidate)!;
      return { ...instruction, inspection: movementWitness({ ...outcome, before: configuration, candidate }, movement) };
    }
  });
}

/** Internal semantic entry point for resolution and replay over a pinned realization. */
export function createConcreteKernel(model: UjgModel, layout: Layout, root: string): SemanticKernel {
  return Object.freeze({ ...createKernel(model), open: realize(model, layout, root) });
}

/** Narrows an internal `SemanticKernel` to the resolver-facing `KernelView`. */
export function asKernelView(kernel: SemanticKernel): KernelView {
  return Object.freeze({
    open: kernel.open,
    candidates: kernel.candidates,
    permittedMoves: kernel.permittedMoves,
    completionBlocker: kernel.completionBlocker,
    footprint: kernel.footprint,
    apply: kernel.apply
  });
}

export const kernelView = (model: UjgModel, rules: readonly MoveRule[] = defaultRules): KernelView => asKernelView(createKernel(model, rules));

/** Every structural candidate of the active configuration, supported or not, in a stable order. */
export const candidates = (model: UjgModel, configuration: Configuration): readonly Candidate[] => evaluate(model, configuration, defaultRules).offered;

/** Candidates permitted right now: not held by an active invocation, and under required-movement precedence. */
export const permittedMoves = (model: UjgModel, configuration: Configuration): readonly Candidate[] => evaluate(model, configuration, defaultRules).permitted;

/** Applies a candidate that the current configuration permits and this binding supports. */
export const apply = (model: UjgModel, configuration: Configuration, candidate: Candidate): Configuration => createKernel(model).apply(configuration, candidate);
