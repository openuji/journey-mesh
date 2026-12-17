// What has been experienced, and the instructions made of it. A relationship is applied here once the Graph permits it:
// it is performed, observed and emitted, or, where an observation that comes first lacks a member identity, nothing of it
// is and that gap is returned. Concrete information serves the relationship it was read for: what an arrival or a movement
// establishes with it stays, and the information itself does not.
import type { JourneySourceReferences } from "@journey-mesh/execution-model";

import { unsupported } from "../errors.js";
import { establishArrival } from "../graph/arrivals.js";
import { ancestry, journeyOccurrence, journeyPath, nestedIn, activeJourneys, withinScope, type CompositeOccurrence, type Configuration, type JourneyOccurrence, type OccurrenceId } from "../graph/configuration.js";
import { observableLeaves, suspensionsOf } from "../graph/invocation.js";
import { collectionOf } from "../graph/model.js";
import { sameScope, scopeOf, stayOf } from "../graph/position.js";
import type { OpenRef } from "../graph/scope.js";
import { awaitsMember } from "../instruction.js";
import type { UjgModel } from "../model/model.js";
import type { EligibilityBasis } from "../modules/condition.js";
import type { Id } from "../modules/core.js";
import { entryBindingsOf } from "../modules/entry-binding.js";
import type { Recognition } from "../modules/observability.js";
import { combinedInput, type RepresentationInput } from "../representation.js";
import { assignmentFor } from "../surface/assignment.js";
import type { ReplayedMove } from "./checks.js";
import { describeOmitted, notReached, scopeLeftBy, unverifiedRetention, type ScopeClassification } from "./evidence.js";
import { arrivalInAncestry, describeFrontier, type ConcreteFrontier } from "./frontier.js";
import { instructionFor } from "./instructions.js";
import { createKernel, type Candidate, type SemanticKernel } from "./kernel.js";
import type { MemberRequirement } from "./members.js";
import { sessionId, type CompletionMode, type Resolver, type SessionKey } from "./resolver.js";
import { heldTargets, recognitionOf, type Targets } from "./targets.js";
import { checkpoint, type Checkpoint, type PlannedInstruction, type ResolvedMove } from "./walk.js";

/** The most proposals plus proposed steps one resolution accepts. It bounds the work returned, not the time to return it. */
export const stepLimit = 4096;

export type Emitted = PlannedInstruction & Readonly<{
  session: SessionKey;
  references: JourneySourceReferences;
  opensEntry: boolean;
  /** The frame entry to open, when it is not the instruction's own entry. Only with `opensEntry`. */
  entryOpening?: Id;
  /** How the members it lies in or at are found. */
  recognition: Recognition;
}>;

type Move = { -readonly [K in keyof ReplayedMove]: ReplayedMove[K] };

export type Session = {
  readonly key: SessionKey;
  /** Distinct for each opening of a session. */
  readonly instance: number;
  configuration: Configuration;
  /** How each member it stays at is found, which is all that is kept of what was read to establish it. */
  located: Targets;
  /** What the members of the StateCollections it meets are matched against. */
  sought: readonly MemberRequirement[];
  /** Leaves whose observation is due at the next stable checkpoint. */
  readonly due: Set<OccurrenceId>;
  /** The configuration at the last checkpoint. */
  checkpoint?: Configuration;
  /** Stays observed since the last movement, and at all. */
  readonly seen: Set<OccurrenceId>;
  readonly everSeen: Set<OccurrenceId>;
  /** Movements that the next checkpoint follows. */
  readonly unanchored: Move[];
  provenance: JourneySourceReferences;
  /** The frame entry that the next operation opens, after an independent arrival. */
  opening?: Readonly<{ entry?: Id }>;
  /** The last thing the session did. */
  last?: Emitted;
};

/** What a movement is taken under. */
export type MoveAuthority = Readonly<{
  provenance: JourneySourceReferences;
  /** What its guard was judged on. */
  basis?: EligibilityBasis;
  /** What the work it leaves behind is reported under, and how that was judged. */
  reportedAs: string;
  classification?: ScopeClassification;
  /** Runs when the Graph has performed it, before anything is recorded. */
  performed?(resolved: ResolvedMove): void;
}>;

/** How an independent arrival is made. */
export type Opening = Readonly<{
  provenance: JourneySourceReferences;
  sought?: readonly MemberRequirement[];
  /** Runs when the arrival is known to be possible, before anything is observed for it. */
  accepted?(configuration: Configuration): void;
}>;

function stampOf(resolver: Pick<Resolver, "name" | "policies">): JourneySourceReferences {
  const policies = Object.entries(resolver.policies ?? {}).map(([slot, value]) => `${slot}=${value}`).sort();
  return { resolver: resolver.name, ...(policies.length ? { resolverPolicies: policies } : {}) };
}

export class Experience {
  readonly sessions = new Map<string, Session>();
  readonly instructions: Emitted[] = [];
  readonly moves: Move[] = [];
  /** The proposal that is being applied. */
  proposal = "";
  proposalIndex = 0;
  /** The kernel over what was supplied, and what was read for the relationship being resolved. */
  kernel: SemanticKernel;
  private input: RepresentationInput;
  private readonly asked = new Set<string>();
  private readonly stamp: JourneySourceReferences;
  private opened = 0;
  private checkpoints = 0;
  private readonly scopeLeft: string[] = [];
  private readonly excluded = new Map<string, string>();
  private readonly retention: string[] = [];
  private readonly unobserved = new Map<string, string>();
  private readonly suspended: string[] = [];
  private readonly discovered = new Set<Id>();

  constructor(
    readonly model: UjgModel,
    private readonly supplied: SemanticKernel,
    private readonly resolver: Pick<Resolver, "name" | "policies">,
    private readonly completion: CompletionMode = "reject-active-invocations"
  ) {
    this.kernel = supplied;
    this.input = { structure: supplied.representation.structure, recognition: supplied.representation.recognition };
    this.stamp = stampOf(resolver);
  }

  reject(message: string): never {
    return unsupported(`Resolver ${this.resolver.name} proposal ${this.proposal}: ${message}`);
  }

  session(id: string, action: string): Session {
    return this.sessions.get(id) ?? this.reject(`${action} in ${id}, which was never opened`);
  }

  /** Takes in what was read at `gap`; the member of an arrival is established on its stay. */
  acquire(gap: ConcreteFrontier, answer: RepresentationInput): void {
    const address = JSON.stringify({ ...gap, locators: undefined });
    if (this.asked.has(address)) unsupported(`${describeFrontier(gap)} is asked for again: what was read there does not let the resolution go on`);
    this.asked.add(address);
    this.input = combinedInput(this.input, answer);
    this.kernel = createKernel(this.model, this.input);
    const [disagreement] = this.kernel.representation.disagreements;
    if (disagreement) unsupported(`What was recognized at ${describeFrontier(gap)} disagrees with what was expected: ${disagreement}`);
    if (gap.kind !== "arrival") return;
    const session = this.sessions.get(sessionId(gap.session))!;
    session.configuration = establishArrival(session.configuration, gap, answer.structure!.arrivals![0]!.members[0]!);
    session.located = heldTargets(session.located, this.kernel.representation.recognition, session.configuration);
  }

  /** Ends the relationship whose information was read: the next one reads its own. */
  conclude(): void {
    const { structure, recognition } = this.supplied.representation;
    this.input = { structure, recognition };
    this.kernel = this.supplied;
    this.asked.clear();
  }

  private blockers() {
    return [...this.sessions].flatMap(([id, { configuration }]) => {
      const blocker = this.kernel.completionBlocker(configuration);
      return blocker ? [{ id, blocker }] : [];
    });
  }

  private assertNone(kind: "required" | "constraint", action: string): void {
    const found = this.blockers().find((item) => item.blocker.kind === kind);
    if (found) this.reject(`${action} ${kind === "required" ? "before" : "while"} ${found.blocker.description}${kind === "required" ? "" : " is active"} in ${found.id}`);
  }

  assertNoRequired(action: string): void {
    this.assertNone("required", action);
  }

  /** Whether an arrival can be had now: nothing required is left, and no invocation is under way. */
  assertNothingPending(action: string): void {
    this.assertNone("required", action);
    this.assertNone("constraint", action);
  }

  private observableIn(session: Session, ids: ReadonlySet<OccurrenceId>): readonly JourneyOccurrence[] {
    return observableLeaves(session.configuration).filter((leaf) => ids.has(leaf.id));
  }

  /** The arrival that an observation of `leaves` waits for, if one of them lacks a member identity. */
  private owedBy(session: Session, leaves: readonly JourneyOccurrence[]): ConcreteFrontier | undefined {
    const waiting = leaves.filter((leaf) => awaitsMember(this.model.graph, { kind: "state", ...stayOf(session.configuration, leaf) }));
    if (!waiting.length) return undefined;
    const owed = arrivalInAncestry(this.model, session.configuration, waiting, session.sought);
    return owed ? { session: session.key, ...owed } : unsupported(`Concrete member identity at ${waiting[0]!.vertex} is unresolved`);
  }

  private opensWith({ opening: pending }: Session, entry: Id): Pick<Emitted, "opensEntry" | "entryOpening"> {
    if (pending?.entry === undefined) return { opensEntry: false };
    return { opensEntry: true, ...(pending.entry === entry ? {} : { entryOpening: pending.entry }) };
  }

  private observationOf(session: Session, point: Checkpoint, index: number, provenance: JourneySourceReferences): Emitted {
    const { occurrence, entry, journey: _journey, continuity: _continuity, ...stay } = point.observations[index]!;
    return {
      instruction: { kind: "state", ...stay }, occurrence, entry, checkpoint: point.index, session: session.key, recognition: recognitionOf(session.located),
      references: { ...provenance, ...this.stamp, proposal: this.proposal, occurrenceId: occurrence, checkpoint: String(point.index) }, ...this.opensWith(session, entry)
    };
  }

  private emit(session: Session, item: Emitted): void {
    session.last = item;
    session.opening = undefined;
    this.instructions.push(item);
  }

  /**
   * Observes `leaves` at one checkpoint. Where one of them lacks a member identity nothing of the checkpoint is made:
   * its leaves stay due, and the arrival that has to be identified is returned.
   */
  private observe(session: Session, leaves: readonly JourneyOccurrence[], provenance: JourneySourceReferences): ConcreteFrontier | undefined {
    const owed = this.owedBy(session, leaves);
    if (owed) {
      for (const leaf of leaves) session.due.add(leaf.id);
      return owed;
    }
    const point = checkpoint(session.configuration, this.checkpoints++, leaves, session.checkpoint);
    for (const [index, { vertexOccurrence }] of point.observations.entries()) {
      this.emit(session, this.observationOf(session, point, index, provenance));
      session.seen.add(vertexOccurrence);
      session.everSeen.add(vertexOccurrence);
    }
    session.due.clear();
    if (point.observations.length) this.anchor(session, this.instructions.length - 1);
    this.retention.push(...unverifiedRetention(point));
    return undefined;
  }

  /** What the checkpoint ending at `atInstruction` anchors for the movements since the previous one. */
  private anchor(session: Session, atInstruction: number): void {
    for (const move of session.unanchored) move.atInstruction = atInstruction;
    this.settleReturns(session);
    session.unanchored.length = 0;
  }

  /** Whether the stay each pending invocation return resumed has survived to a configuration that can be observed. */
  private settleReturns({ unanchored, configuration }: Session): void {
    if (!unanchored.length || !observableLeaves(configuration).length) return;
    const stays = new Set([...configuration.journeys.values()].map((item) => item.vertexOccurrence));
    for (const move of unanchored) {
      if (move.invocationReturn && move.invocationReturn.sourceCurrent === undefined) {
        move.invocationReturn = { ...move.invocationReturn, sourceCurrent: stays.has(move.invocationReturn.source) };
      }
    }
  }

  /** What is due in every session but `except`, before another acts or the experience ends. */
  flush(except?: string): ConcreteFrontier | undefined {
    for (const [id, session] of this.sessions) {
      if (id === except) continue;
      if (!session.due.size) {
        this.settleReturns(session);
        continue;
      }
      const owed = this.observe(session, this.observableIn(session, session.due), session.provenance);
      if (owed) return owed;
    }
    return undefined;
  }

  private openAssigned({ entry, select }: OpenRef, key: SessionKey): Configuration {
    const configuration = this.kernel.open({ entry, ...(select ? { select } : {}) });
    const leaves = observableLeaves(configuration).map((item) => item.id);
    const assigned = leaves.length ? assignmentFor(this.model, configuration, leaves, entry) : key;
    if (sessionId(assigned) !== sessionId(key)) this.reject(`opens ${entry} for ${sessionId(key)}, but it is assigned to ${sessionId(assigned)}`);
    return configuration;
  }

  /** An independent arrival: `open` activates its entry for the session, whose first operation opens the frame. */
  open(open: OpenRef, key: SessionKey, { provenance, sought = [], accepted }: Opening): ConcreteFrontier | undefined {
    const id = sessionId(key);
    this.assertNothingPending(`opens ${open.entry}`);
    const configuration = this.openAssigned(open, key);
    accepted?.(configuration);
    const previous = this.sessions.get(id);
    if (previous) this.discover(previous.configuration);
    const owed = this.flush();
    if (owed) return owed;
    if (previous) this.recordUnobserved(previous);
    const session: Session = {
      key, instance: ++this.opened, configuration, located: heldTargets(new Map(), this.kernel.representation.recognition, configuration), sought,
      due: new Set(), seen: new Set(), everSeen: new Set(), unanchored: [], provenance, opening: { entry: frameOpening(this.model, configuration) }
    };
    this.sessions.set(id, session);
    const leaves = observableLeaves(configuration);
    // The arrival has happened: what it owes stays due for whatever is done next.
    if (leaves.length === 1) this.observe(session, leaves, provenance);
    return undefined;
  }

  /** An arrival by continuation: what is due, and the one observable leaf of its `subjects`. */
  observeArrival(id: string, subjects: readonly OccurrenceId[], provenance: JourneySourceReferences): void {
    const session = this.sessions.get(id)!;
    const leaves = observableLeaves(session.configuration).filter((leaf) => subjects.some((scope) => withinScope(session.configuration, leaf.id, scope)));
    const targets = new Set([...session.due, ...(leaves.length === 1 ? [leaves[0]!.id] : [])]);
    if (targets.size) this.observe(session, this.observableIn(session, targets), provenance);
  }

  /** The observation of one active leaf that was asked for, with whatever is due. */
  observeStay(id: string, leaf: JourneyOccurrence, provenance: JourneySourceReferences): ConcreteFrontier | undefined {
    const owed = this.flush(id);
    if (owed) return owed;
    const session = this.sessions.get(id)!;
    const targets = new Set(session.due);
    if (!session.seen.has(leaf.vertexOccurrence)) targets.add(leaf.id);
    return targets.size ? this.observe(session, this.observableIn(session, targets), provenance) : undefined;
  }

  private assertPermitted(id: string, candidate: Candidate): void {
    const at = `${candidate.edge} at ${candidate.source}`;
    const others = this.blockers().filter((item) => item.id !== id);
    const constraint = others.find((item) => item.blocker.kind === "constraint");
    if (constraint) this.reject(`${at} is proposed while ${constraint.blocker.description} is active`);
    const denial = this.kernel.denialFor(this.sessions.get(id)!.configuration, candidate);
    if (denial?.kind === "constraint") this.reject(`${at} is proposed while ${denial.description} is active`);
    const required = others.find((item) => item.blocker.kind === "required");
    if (required) this.reject(`${candidate.edge} is proposed while ${required.blocker.description} is not taken`);
    if (denial?.kind === "required") this.reject(`${candidate.edge} is proposed while ${denial.description} is not taken`);
    if (denial) this.reject(`${at} is not a current supported candidate in ${id}`);
  }

  /** What has to be observed or identified before a movement: what is due, and where it is taken from. */
  private owedBefore(id: string, candidate: Candidate): ConcreteFrontier | undefined {
    const owed = this.flush(id);
    if (owed) return owed;
    const session = this.sessions.get(id)!;
    const source = arrivalInAncestry(this.model, session.configuration, [session.configuration.journeys.get(candidate.source)!], session.sought);
    if (source) return { session: session.key, ...source };
    // A required exit continuation follows its exit with no stable configuration between them to observe.
    if (candidate.required) return undefined;
    const targets = new Set(session.due);
    const leaf = observableLeaves(session.configuration).find((item) => item.id === candidate.source);
    if (leaf && !session.seen.has(leaf.vertexOccurrence)) targets.add(leaf.id);
    if (targets.size) return this.observe(session, this.observableIn(session, targets), session.provenance);
    this.settleReturns(session);
    return undefined;
  }

  /** Takes a movement that the Graph permits and this binding executes, under the authority it is given. */
  move(id: string, candidate: Candidate, authority: MoveAuthority): ConcreteFrontier | undefined {
    this.assertPermitted(id, candidate);
    if (!candidate.supported) unsupported(candidate.reason ?? "unsupported movement");
    const owed = this.owedBefore(id, candidate);
    if (owed) return owed;
    const session = this.sessions.get(id)!;
    const before = session.configuration;
    const offered = this.kernel.candidates(before);
    // The one application of this relationship: everything after it reads the movement it resolved.
    const resolved = this.kernel.take(before, candidate);
    authority.performed?.(resolved);
    for (const item of offered) this.discovered.add(item.edge);
    this.scopeLeft.push(...scopeLeftBy(resolved, offered, authority.classification).map((entry) => `${authority.reportedAs}: ${describeOmitted(entry)}`));
    if (resolved.entered.length) this.assertAssignment(id, resolved.after, candidate.edge);
    session.configuration = resolved.after;
    session.located = heldTargets(session.located, this.kernel.representation.recognition, before, resolved.after);
    this.emitMove(session, resolved, authority);
    return undefined;
  }

  private assertAssignment(id: string, configuration: Configuration, edge: Id): void {
    const active = activeJourneys(configuration).map((item) => item.id);
    if (!active.length) return;
    const assigned = sessionId(assignmentFor(this.model, configuration, active, edge));
    if (assigned !== id) this.reject(`moves ${edge} for ${id}, but it is assigned to ${assigned}`);
  }

  /** The instruction and check move of an applied movement, and what it makes due at the next checkpoint. */
  private emitMove(session: Session, resolved: ResolvedMove, { provenance, basis }: MoveAuthority): void {
    const { candidate, invocationReturn } = resolved;
    const planned = instructionFor(this.model.graph, resolved);
    const references: JourneySourceReferences = Object.freeze({
      ...provenance, ...guardProvenance(candidate, basis), ...this.stamp, proposal: this.proposal, occurrenceId: planned.occurrence
    });
    const move: Move = {
      ref: `m${this.moves.length}`, proposalIndex: this.proposalIndex, proposal: this.proposal,
      sessionInstance: session.instance, session: session.key, edge: candidate.edge, source: candidate.source,
      sourceVertex: candidate.from.vertexOccurrence, entry: planned.entry, instructionIndex: this.instructions.length, references,
      ...(invocationReturn ? { invocationReturn } : {})
    };
    this.emit(session, {
      ...planned, session: session.key, recognition: recognitionOf(session.located),
      references: { ...references, ...concreteProvenance(candidate) }, ...this.opensWith(session, planned.entry)
    });
    this.moves.push(move);
    session.unanchored.push(move);
    this.queueAfter(session, resolved);
    if (session.seen.size) session.checkpoint = resolved.before;
    session.seen.clear();
    session.provenance = provenance;
  }

  /** What a movement makes due: the one leaf it entered, and the source stay an invocation returns to. */
  private queueAfter(session: Session, { after, entered, invocationReturn }: ResolvedMove): void {
    const leaves = observableLeaves(after);
    const live = new Set(leaves.map((leaf) => leaf.id));
    for (const id of [...session.due]) if (!live.has(id)) session.due.delete(id);
    const arrived = leaves.filter((leaf) => entered.includes(leaf.id));
    if (arrived.length === 1) session.due.add(arrived[0]!.id);
    const resumed = invocationReturn && leaves.find((leaf) => leaf.vertexOccurrence === invocationReturn.source);
    if (resumed) session.due.add(resumed.id);
  }

  /** Records, once for each opening of a session, what Scenario Conditions left aside. */
  exclude(id: string, address: string, description: string): void {
    const key = JSON.stringify([this.sessions.get(id)!.instance, address]);
    if (!this.excluded.has(key)) this.excluded.set(key, description);
  }

  private discover(configuration: Configuration): void {
    for (const item of this.kernel.candidates(configuration)) this.discovered.add(item.edge);
  }

  private recordUnobserved({ instance, configuration, everSeen }: Session): void {
    const leaves = observableLeaves(configuration)
      .filter((leaf) => !everSeen.has(leaf.vertexOccurrence))
      .sort((left, right) => journeyPath(configuration, left.id).localeCompare(journeyPath(configuration, right.id)));
    for (const leaf of leaves) this.unobserved.set(`${instance}:${leaf.vertexOccurrence}`, `${leaf.journey} at ${leaf.vertex} (${leaf.id}): active sibling not observed`);
  }

  /** Completes the experience as far as the Graph asks: where an observation is owed, nothing is asserted past it. */
  end(): ConcreteFrontier | undefined {
    const owed = this.flush();
    if (owed) return owed;
    this.assertNone("required", "ends");
    if (this.completion === "reject-active-invocations") this.assertNone("constraint", "ends");
    else this.suspended.push(...[...this.sessions].flatMap(([id, { configuration }]) => suspensionsOf(configuration).map((item) => `${id}: ${item.description}`)).sort());
    for (const session of this.sessions.values()) {
      this.discover(session.configuration);
      this.recordUnobserved(session);
    }
    return undefined;
  }

  /** The leaves a page is read at for a gap, where the session has done nothing yet that says where. */
  private leavesAt({ configuration }: Session, gap: ConcreteFrontier): readonly JourneyOccurrence[] {
    return observableLeaves(configuration).filter((leaf) => {
      if (gap.kind === "arrival") {
        return ancestry(configuration, leaf.id).some((item) => item.entry === gap.entry && item.vertex === gap.vertex && sameScope(scopeOf(configuration, item), gap.scope));
      }
      const scope = scopeOf(configuration, leaf);
      if (gap.kind !== "objective") return leaf.vertex === gap.source.vertex && leaf.member?.key === gap.source.member && sameScope(scope, gap.source.scope);
      return collectionOf(this.model.graph, leaf.vertex)?.id === gap.collection && sameScope(scope, gap.scope);
    });
  }

  /**
   * Where `gap` is read: the last thing its session did. A session that has done nothing yet observes the one stay the gap
   * is at, or else the observation that waits there says where.
   */
  stopAt(gap: ConcreteFrontier): Readonly<{ last?: Emitted; located: Recognition }> {
    const session = this.sessions.get(sessionId(gap.session))!;
    if (!session.last && gap.kind !== "arrival") {
      const matches = this.leavesAt(session, gap);
      if (matches.length === 1) this.observe(session, matches, session.provenance);
    }
    const [leaf] = session.last ? [] : this.leavesAt(session, gap);
    const waiting = leaf && this.observationOf(session, checkpoint(session.configuration, this.checkpoints, [leaf], session.checkpoint), 0, session.provenance);
    const last = session.last ?? waiting;
    return { located: recognitionOf(session.located), ...(last ? { last } : {}) };
  }

  /** What the experience left aside: planned coverage, never anything that ran. */
  evidence() {
    const { disagreements } = this.kernel.representation;
    return {
      scopeLeft: [...this.scopeLeft],
      ...(disagreements.length ? { representationDisagreements: disagreements } : {}),
      ...(this.excluded.size ? { conditionExcluded: [...this.excluded.values()] } : {}),
      unverifiedRetention: [...this.retention],
      ...(this.unobserved.size ? { unobserved: [...this.unobserved.values()] } : {}),
      ...(this.suspended.length ? { activeInvocations: [...this.suspended] } : {}),
      notReached: notReached(this.model, this.discovered)
    };
  }
}

/** The evidence keys the experience owns, which no resolver's evidence may take. */
export const experienceEvidenceKeys = {
  scopeLeft: true, representationDisagreements: true, conditionExcluded: true, unverifiedRetention: true, unobserved: true, activeInvocations: true, notReached: true
} as const satisfies Record<keyof ReturnType<Experience["evidence"]>, true>;

/** The published provenance of a member crossing or an entry selection. */
function concreteProvenance({ from, targetMember: destination, toEntry: selectedEntry, arrivals, established }: Candidate): JourneySourceReferences {
  return from.member || destination || arrivals || established !== undefined
    ? { concrete: JSON.stringify({ from, destination, selectedEntry, arrivals }) } : {};
}

function guardProvenance(candidate: Candidate, basis?: EligibilityBasis): JourneySourceReferences {
  if (candidate.guard === undefined) return {};
  return {
    guardCondition: candidate.guard,
    ...(candidate.conditionSets.length ? { conditionSets: candidate.conditionSets } : {}),
    ...(basis === undefined ? {} : { eligibilityBasis: basis })
  };
}

const hasBinding = (model: UjgModel, entry: Id) => entryBindingsOf(model.entryBinding, entry).length > 0;

/**
 * The entry an independent arrival opens: the outermost bound entry, descending only through CompositeStates with a
 * single child. Several children with bound entries and no bound frame name no opening: that is unsupported, never a
 * choice by order. Without any binding, nothing opens and the initial state is a declared precondition of the run.
 */
export function frameOpening(model: UjgModel, configuration: Configuration): Id | undefined {
  const root = [...configuration.journeys.values()].find((item) => item.parentScope === undefined);
  if (root) return openingFrom(model, configuration, root.id);
  return openingIn(model, configuration, [...configuration.composites.values()].find((item) => item.parentJourney === undefined)!);
}

function openingFrom(model: UjgModel, configuration: Configuration, id: string): Id | undefined {
  const occurrence = journeyOccurrence(configuration, id);
  if (hasBinding(model, occurrence.entry)) return occurrence.entry;
  const composite = configuration.composites.get(occurrence.vertexOccurrence);
  return composite ? openingIn(model, configuration, composite) : undefined;
}

function openingIn(model: UjgModel, configuration: Configuration, composite: CompositeOccurrence): Id | undefined {
  if (composite.children.length === 1) return openingFrom(model, configuration, composite.children[0]);
  const bound = nestedIn(configuration, composite.id).journeys.map((id) => journeyOccurrence(configuration, id).entry).filter((entry) => hasBinding(model, entry));
  if (bound.length) unsupported(`${composite.composite} has several children with EntryBindings (${[...new Set(bound)].join(", ")}) and no bound frame entry; the entry to open must be explicit`);
  return undefined;
}
