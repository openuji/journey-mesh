// The core every resolver goes through (A1, D9): replay each proposal from an empty configuration per session, accept
// only current supported candidates, take required exit continuations at once, observe every current leaf at each
// stable configuration (D7), and decide the one physical entry opening of each independent arrival (decision 5). An
// explicit opening establishes or replaces its session's configuration; it resets no application data. Completion
// and cycle rules belong to resolvers: replay only bounds the work a resolver returns.
import type { JourneySourceReferences } from "@openuji/journey-execution-model";

import { unsupported } from "../document.js";
import type { Id, UjgModel } from "../model/model.js";
import { assignmentFor } from "../semantics/assignment.js";
import type { Candidate } from "../semantics/candidates.js";
import { journeyOccurrence, nestedIn, type CompositeOccurrence, type Configuration } from "../semantics/configuration.js";
import { createKernel, type SemanticKernel } from "../semantics/kernel.js";
import { checkpoint, resolveMove } from "../semantics/walk.js";
import { describeOmitted, notReached, scopeLeftBy, unverifiedRetention } from "./evidence.js";
import { refersTo, sessionId, type PathProposal, type ProposedStep, type Resolver, type SessionKey } from "./resolver.js";
import { moveInstruction, type PlannedInstruction } from "./walk.js";

export type ReplayedInstruction = PlannedInstruction & Readonly<{
  session: SessionKey;
  references: JourneySourceReferences;
  opensEntry: boolean;
  /** The frame entry to open, when it is not the instruction's own entry. Only with `opensEntry`. */
  entryOpening?: Id;
}>;

export type Replay = Readonly<{ instructions: readonly ReplayedInstruction[]; evidence: JourneySourceReferences }>;

/** The most proposals plus proposed steps one replay accepts. It bounds the work returned, not the time to return it. */
export const replayLimit = 4096;

type Session = {
  key: SessionKey;
  configuration: Configuration;
  /** The configuration at the last checkpoint. */
  observed?: Configuration;
  /** Moved since the last checkpoint. */
  dirty: boolean;
  provenance: JourneySourceReferences;
  /** The opening the session's next operation performs, set by an independent arrival. */
  opening?: Readonly<{ entry?: Id }>;
};

type Replayer = {
  model: UjgModel;
  kernel: SemanticKernel;
  resolver: string;
  /** The resolver and its effective policies, on every operation. */
  stamp: JourneySourceReferences;
  proposal: string;
  sessions: Map<string, Session>;
  instructions: ReplayedInstruction[];
  checkpoints: number;
  scopeLeft: string[];
  unverified: string[];
  discovered: Set<Id>;
};

export function replay(
  model: UjgModel,
  resolver: Pick<Resolver, "name" | "policies">,
  proposals: readonly PathProposal[],
  kernel: SemanticKernel = createKernel(model)
): Replay {
  const steps = proposals.reduce((total, proposal) => total + proposal.steps.length, 0);
  if (proposals.length + steps > replayLimit) unsupported(`Resolver ${resolver.name}: ${proposals.length} proposals with ${steps} steps exceed the replay limit of ${replayLimit}`);
  const state: Replayer = {
    model, kernel, resolver: resolver.name, stamp: stampOf(resolver), proposal: "", sessions: new Map(), instructions: [], checkpoints: 0, scopeLeft: [], unverified: [], discovered: new Set()
  };
  for (const proposal of proposals) {
    state.proposal = proposal.name;
    for (const step of proposal.steps) replayStep(state, step);
    finishProposal(state);
  }
  const own = { scopeLeft: state.scopeLeft, unverifiedRetention: state.unverified, notReached: notReached(model, state.discovered) };
  return Object.freeze({ instructions: Object.freeze(state.instructions), evidence: { ...resolverEvidence(state, proposals, own), ...own } });
}

/**
 * The proposals' evidence, the lists under one key concatenated in proposal order. Evidence belongs to its producer:
 * a resolver's explains its decisions and never takes a key of what replay derives itself.
 */
function resolverEvidence(state: Replayer, proposals: readonly PathProposal[], own: object): Record<string, string[]> {
  const evidence: Record<string, string[]> = {};
  for (const proposal of proposals) {
    state.proposal = proposal.name;
    for (const [key, items] of Object.entries(proposal.evidence ?? {})) {
      if (Object.hasOwn(own, key)) reject(state, `evidence ${key} is replay's own, not a resolver's`);
      if (!Array.isArray(items) || !items.every((item) => typeof item === "string")) reject(state, `evidence ${key} must be a list of strings`);
      evidence[key] = [...evidence[key] ?? [], ...items];
    }
  }
  return evidence;
}

function replayStep(state: Replayer, step: ProposedStep): void {
  if ("open" in step) return open(state, step);
  if ("arrive" in step) return arrive(state, step);
  return move(state, step);
}

const reject = (state: Replayer, message: string): never => unsupported(`Resolver ${state.resolver} proposal ${state.proposal}: ${message}`);

function stampOf(resolver: Pick<Resolver, "name" | "policies">): JourneySourceReferences {
  const policies = Object.entries(resolver.policies ?? {}).map(([slot, value]) => `${slot}=${value}`).sort();
  return { resolver: resolver.name, ...(policies.length ? { resolverPolicies: policies } : {}) };
}

/** Open sessions with an unfinished kernel blocker (a required continuation or an active scope constraint). */
const sessionBlockers = (state: Replayer) => [...state.sessions.values()].flatMap((session) => {
  const blocker = state.kernel.completionBlocker(session.configuration);
  return blocker ? [{ session, blocker }] : [];
});

function assertNothingPending(state: Replayer, action: string): void {
  const blockers = sessionBlockers(state);
  const required = blockers.find((item) => item.blocker.kind === "required");
  if (required) reject(state, `${action} before ${required.blocker.description} in ${sessionId(required.session.key)}`);
  const constrained = blockers.find((item) => item.blocker.kind === "constraint");
  if (constrained) reject(state, `${action} while ${constrained.blocker.description} is active in ${sessionId(constrained.session.key)}`);
}

function open(state: Replayer, step: Extract<ProposedStep, { open: unknown }>): void {
  const key = step.open.session;
  assertNothingPending(state, `opens ${step.open.entry}`);
  const configuration = state.kernel.open(step.open);
  const leaves = state.kernel.observableLeaves(configuration).map((item) => item.id);
  const assigned = leaves.length ? assignmentFor(state.model, configuration, leaves, step.open.entry) : key;
  if (sessionId(assigned) !== sessionId(key)) reject(state, `opens ${step.open.entry} for ${sessionId(key)}, but it is assigned to ${sessionId(assigned)}`);
  flush(state);
  const session: Session = { key, configuration, dirty: false, provenance: step.provenance ?? {}, opening: { entry: frameOpening(state.model, configuration) } };
  state.sessions.set(sessionId(key), session);
  observe(state, session, session.provenance);
}

function arrive(state: Replayer, step: Extract<ProposedStep, { arrive: unknown }>): void {
  const session = state.sessions.get(sessionId(step.arrive.session));
  if (!session) return reject(state, `arrives at ${step.arrive.subject} in ${sessionId(step.arrive.session)}, which was never opened`);
  assertNothingPending(state, `arrives at ${step.arrive.subject}`);
  if (![...session.configuration.composites.values()].some((item) => item.composite === step.arrive.subject)) reject(state, `arrives at ${step.arrive.subject}, which is not current in ${sessionId(session.key)}`);
  flush(state, session);
  observe(state, session, step.provenance ?? {});
}

function assertMoveAllowed(state: Replayer, session: Session, step: Extract<ProposedStep, { move: unknown }>, candidate: Candidate | undefined): Candidate {
  if (!candidate) reject(state, `${step.move.edge} at ${step.move.source} is not a current supported candidate in ${sessionId(session.key)}`);
  const others = sessionBlockers(state).filter((item) => item.session !== session);
  const otherConstraint = others.find((item) => item.blocker.kind === "constraint");
  if (otherConstraint) reject(state, `${step.move.edge} at ${step.move.source} is proposed while ${otherConstraint.blocker.description} is active`);
  const denial = state.kernel.denialFor(session.configuration, candidate!);
  if (denial?.kind === "constraint") reject(state, `${step.move.edge} at ${step.move.source} is proposed while ${denial.description} is active`);
  if (denial?.kind === "unsupported" || denial?.kind === "not-offered") reject(state, `${step.move.edge} at ${step.move.source} is not a current supported candidate in ${sessionId(session.key)}`);
  const otherRequired = others.find((item) => item.blocker.kind === "required");
  if (otherRequired) reject(state, `${step.move.edge} is proposed while ${otherRequired.blocker.description} is not taken`);
  if (denial?.kind === "required") reject(state, `${step.move.edge} is proposed while ${denial.description} is not taken`);
  return candidate!;
}

function assertSessionAssignment(state: Replayer, session: Session, configuration: Configuration, edge: Id): void {
  const active = [...configuration.journeys.values()].filter((item) => item.status === "active").map((item) => item.id);
  if (!active.length) return;
  const assigned = assignmentFor(state.model, configuration, active, edge);
  if (sessionId(assigned) !== sessionId(session.key)) reject(state, `moves ${edge} for ${sessionId(session.key)}, but it is assigned to ${sessionId(assigned)}`);
}

function move(state: Replayer, step: Extract<ProposedStep, { move: unknown }>): void {
  const session = state.sessions.get(sessionId(step.session));
  if (!session) return reject(state, `moves in ${sessionId(step.session)}, which was never opened`);
  const before = session.configuration;
  const offered = state.kernel.candidates(before);
  const candidate = assertMoveAllowed(state, session, step, offered.find((item) => refersTo(step.move, item)));
  // A required exit continuation follows its exit with no stable configuration between them to observe.
  flush(state, candidate.required ? session : undefined);
  const after = state.kernel.apply(before, candidate);
  const resolved = resolveMove(state.model, candidate, before, after);
  if (resolved.entered.length) assertSessionAssignment(state, session, after, candidate.edge);
  for (const item of offered) state.discovered.add(item.edge);
  state.scopeLeft.push(...scopeLeftBy(before, after, candidate, offered).map((entry) => `${String(step.provenance?.stepId ?? state.proposal)}: ${describeOmitted(entry)}`));
  const planned = moveInstruction(state.kernel, resolved);
  state.instructions.push({ ...planned, session: session.key, references: { ...step.provenance, ...state.stamp, proposal: state.proposal, occurrenceId: planned.occurrence }, ...opening(session, planned.entry) });
  Object.assign(session, { configuration: after, dirty: true, provenance: step.provenance ?? {} });
}

function finishProposal(state: Replayer): void {
  assertNothingPending(state, "ends");
  for (const session of state.sessions.values()) for (const item of state.kernel.candidates(session.configuration)) state.discovered.add(item.edge);
  flush(state);
}

/** Checkpoints of sessions that moved since their last one, before anything else happens. */
function flush(state: Replayer, except?: Session): void {
  for (const session of state.sessions.values()) if (session !== except && session.dirty) observe(state, session, session.provenance);
}

function observe(state: Replayer, session: Session, provenance: JourneySourceReferences): void {
  const point = checkpoint(session.configuration, state.checkpoints++, state.kernel.observableLeaves(session.configuration), session.observed);
  for (const item of point.observations) {
    state.instructions.push({
      instruction: { kind: "state", vertex: item.vertex }, occurrence: item.occurrence, entry: item.entry, checkpoint: point.index, session: session.key,
      references: { ...provenance, ...state.stamp, proposal: state.proposal, occurrenceId: item.occurrence, checkpoint: String(point.index) }, ...opening(session, item.entry)
    });
  }
  state.unverified.push(...unverifiedRetention(point));
  Object.assign(session, { observed: session.configuration, dirty: false });
}

/** The session's first operation after an independent arrival opens its frame entry; every other one opens nothing. */
function opening(session: Session, entry: Id): Pick<ReplayedInstruction, "opensEntry" | "entryOpening"> {
  const pending = session.opening;
  session.opening = undefined;
  if (pending?.entry === undefined) return { opensEntry: false };
  return { opensEntry: true, ...(pending.entry === entry ? {} : { entryOpening: pending.entry }) };
}

const hasBinding = (model: UjgModel, entry: Id) => [...model.entryBindings.values()].some((binding) => binding.entry === entry);

/**
 * The entry an independent arrival opens: the outermost bound entry, descending only through CompositeStates with a
 * single child. Several children with bound entries and no bound frame name no opening: that is unsupported, never a
 * choice by order. Without any binding, nothing opens and the initial state is a declared precondition of the run.
 */
function frameOpening(model: UjgModel, configuration: Configuration): Id | undefined {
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
