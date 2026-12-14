// The Graph kernel: what a configuration offers, which of it the Graph permits now, and what performing a movement
// gives. It knows the authored structure and the occurrences only: whether a movement is eligible, wanted or
// executable is decided by its callers.
import { unsupported } from "../errors.js";
import { candidateKey, candidatesAt, compareCandidates, type GraphCandidate } from "./candidates.js";
import { activeJourneys, allocationOrder, type Configuration, type OccurrenceId } from "./configuration.js";
import type { Footprint } from "./footprint.js";
import { suspensionsOf, verifyInvocations, type Suspension } from "./invocation.js";
import { applyLifecycle, calculate, verifyLifecycle, type Lifecycle } from "./lifecycle.js";
import type { GraphModel } from "./model.js";
import { movementOf, unauthorized, type Movement, type Situation } from "./movement.js";
import { arrivalMembers, scopeOf } from "./concrete.js";
import { collectionOf } from "./model.js";
import { assertArrivals } from "./scope.js";

/** Why a configuration cannot cleanly end, open or arrive yet: a pending required movement or an active invocation. */
export type CompletionBlocker<C = GraphCandidate> =
  | Readonly<{ kind: "required"; candidate: C; description: string }>
  | Readonly<{ kind: "constraint"; scope: OccurrenceId; description: string }>;

/** Why a movement cannot currently be applied to a configuration. */
export type MoveDenial =
  | Readonly<{ kind: "not-offered"; reason: string }>
  | Readonly<{ kind: "unsupported"; reason: string }>
  | CompletionBlocker;

/** An offered candidate with its calculation, and what an active invocation denies it for, if one does. */
type Offer = Readonly<{ candidate: GraphCandidate; lifecycle: Lifecycle; held?: MoveDenial }>;

/** One configuration, evaluated once: every question about its movements is answered from here. */
export type Evaluation = Readonly<{
  model: GraphModel;
  configuration: Configuration;
  offers: readonly Offer[];
  /** Every structural candidate, performable or not, in a stable order. */
  offered: readonly GraphCandidate[];
  /** The candidates no active invocation holds, under the precedence of required movements. */
  permitted: readonly GraphCandidate[];
  blocker?: CompletionBlocker;
}>;

/** The suspension that holds an occurrence, by that occurrence. */
type Holds = Readonly<{ suspended: ReadonlyMap<OccurrenceId, Suspension>; retained: ReadonlyMap<OccurrenceId, Suspension> }>;

const holdsOf = (suspensions: readonly Suspension[]): Holds => ({
  suspended: new Map(suspensions.map((item) => [item.stay, item])),
  retained: new Map(suspensions.flatMap((item) => item.retained.map((id) => [id, item] as const)))
});

const at = ({ candidate }: Situation) => `${candidate.edge} at ${candidate.source}`;

/**
 * The authorized calculation of a candidate. A stated movement the Graph does not ground, or an unlimited candidate
 * without one that can be performed, is a defect of this binding and fails every question about it.
 */
export function authorizedLifecycle(situation: Situation, movement: Movement | undefined): Lifecycle {
  const defect = movement && unauthorized(situation, movement);
  if (defect) throw new Error(defect);
  const lifecycle = calculate(situation, movement);
  if (situation.candidate.limit === undefined && !lifecycle.change) throw new Error(`${at(situation)}: a candidate without a limit has no movement to perform`);
  return lifecycle;
}

/** A departure enters a fresh root occurrence, or re-enters the root Journey it left. */
function occupiesDestination(situation: Situation, { movement, departed }: Lifecycle): string | undefined {
  if (movement?.kind !== "depart" || movement.entry === undefined) return undefined;
  const destination = situation.model.entries.get(movement.entry!)!.journey;
  const reentered = departed.filter(({ root }) => root.parentScope === undefined).map(({ root }) => root.id);
  const existing = [...situation.before.journeys.values()].find((item) => item.journey === destination && !reentered.includes(item.id));
  return existing && `${at(situation)}: ${destination} already has occurrence ${existing.id}; only a fresh root occurrence or re-entry of the departed root Journey is supported`;
}

/**
 * A suspended stay is neither changed nor left, unless the movement cancels what suspends it. Each invocation holds only
 * its own source, so a departure that leaves the source of an invocation it does not cancel is deferred, whichever branch
 * the other invocation belongs to.
 */
function leavesSuspendedSource({ before }: Situation, { writes, cancelled }: Lifecycle, { suspended }: Holds): string | undefined {
  for (const id of writes) {
    const vertex = before.journeys.get(id)?.vertexOccurrence;
    const blocker = vertex === undefined ? undefined : suspended.get(vertex);
    if (blocker && !cancelled.some((invoked) => invoked.id === blocker.scope)) return `leaving suspended source ${id} while ${blocker.description} is active is not supported`;
  }
  return undefined;
}

const constraintBy = ({ scope, description }: Suspension) => Object.freeze({ kind: "constraint", scope, description } as const);
const limited = (reason: string): MoveDenial => Object.freeze({ kind: "unsupported", reason });

/**
 * An offered candidate with its calculation and everything this implementation cannot perform of it. Graph itself forbids
 * a retained CompositeState its parent movements, an exit continuation included, which stays offered until released:
 * that denies permission and is no limit. Leaving a suspended source is a limit that also withholds permission.
 */
function assess(situation: Situation, holds: Holds): Offer {
  const { candidate } = situation;
  const lifecycle = authorizedLifecycle(situation, movementOf(situation.model, candidate));
  const retainedBy = holds.retained.get(candidate.sourceVertex);
  const deferred = retainedBy ? undefined : leavesSuspendedSource(situation, lifecycle, holds);
  const limit = candidate.limit ?? occupiesDestination(situation, lifecycle) ?? deferred;
  const offered = Object.freeze(limit === candidate.limit ? candidate : { ...candidate, limit });
  if (retainedBy) return { candidate: offered, lifecycle, held: constraintBy(retainedBy) };
  return { candidate: offered, lifecycle, ...(deferred === undefined ? {} : { held: limited(limit!) }) };
}

const requiredBy = (candidate: GraphCandidate) => Object.freeze({ kind: "required", candidate, description: `the required exit continuation ${candidate.edge}` } as const);

/**
 * The pending required exit continuations among the available movements, all at one source. A continuation is taken as
 * soon as it is available, so continuations pend at two sources only when ending an invocation releases several retained
 * CompositeStates at once: a CompositeState several invocations retain is released by the last of them. Those would need
 * an order this binding does not define.
 */
function pendingRequired(available: readonly GraphCandidate[]): readonly GraphCandidate[] {
  const required = available.filter((candidate) => candidate.required);
  const sources = [...new Set(required.map((candidate) => candidate.source))];
  if (sources.length > 1) unsupported(`Required exit continuations are pending at several sources (${sources.join(", ")}); they have no defined order`);
  return required;
}

/**
 * What keeps a configuration from ending: a required continuation, else an active invocation that has to complete. The
 * latest allocated one is a representative: it names one unfinished obligation and orders nothing, since independent
 * invocations complete in any order and the configuration ends only when every one has.
 */
function blockerOf(required: GraphCandidate | undefined, suspensions: readonly Suspension[]): CompletionBlocker | undefined {
  if (required) return requiredBy(required);
  if (!suspensions.length) return undefined;
  return constraintBy(suspensions.reduce((found, next) => (allocationOrder(next.scope) > allocationOrder(found.scope) ? next : found)));
}

/** The occurrences that originate movements: the active ones, except at a suspended stay. */
const originating = (configuration: Configuration, { suspended }: Holds) => activeJourneys(configuration).filter((item) => !suspended.has(item.vertexOccurrence));

/** Expand child collection arrivals by using the same lifecycle that will perform the movement. */
function arrivingCandidates(situation: Situation): readonly GraphCandidate[] {
  const { model, before, candidate } = situation;
  if (candidate.limit || !before.structure?.arrivals?.length) return [candidate];
  const lifecycle = authorizedLifecycle(situation, movementOf(model, candidate));
  const after = applyLifecycle(before, lifecycle);
  const arrivals = [...after.journeys.values()].filter((item) => !item.member && collectionOf(model, item.vertex)
    && before.journeys.get(item.id)?.vertexOccurrence !== item.vertexOccurrence)
    .map((item) => ({ item, members: arrivalMembers(before.structure, item.entry, scopeOf(after, item)) }));
  const absent = arrivals.find(({ members }) => members?.length === 0);
  if (absent) return [{ ...candidate, limit: `Collection arrival at ${absent.item.entry} has no member` }];
  const members = arrivals.find(({ members }) => members !== undefined)?.members;
  if (!members) return [candidate];
  return members.flatMap((member) => arrivingCandidates({ ...situation, candidate: { ...candidate, arrivals: [...candidate.arrivals ?? [], member] } }));
}

/** The single authoritative evaluation of a configuration. */
export function evaluate(model: GraphModel, configuration: Configuration): Evaluation {
  const suspensions = suspensionsOf(configuration);
  const holds = holdsOf(suspensions);
  const offers = originating(configuration, holds).flatMap((source) => candidatesAt(model, configuration, source))
    .flatMap((candidate) => arrivingCandidates({ model, before: configuration, candidate }))
    .sort(compareCandidates).map((candidate) => assess({ model, before: configuration, candidate }, holds));
  const available = offers.filter(({ held }) => held === undefined).map(({ candidate }) => candidate);
  const required = pendingRequired(available);
  const blocker = blockerOf(required[0], suspensions);
  return {
    model, configuration, offers, offered: Object.freeze(offers.map(({ candidate }) => candidate)),
    permitted: Object.freeze(required.length ? required : available), ...(blocker ? { blocker } : {})
  };
}

/** Finds the candidate a caller's one identifies: nothing but its identity is taken from the caller. */
const identifiedBy = (requested: GraphCandidate) => {
  const key = candidateKey(requested);
  return (candidate: GraphCandidate) => candidateKey(candidate) === key;
};

const offerOf = ({ offers }: Evaluation, requested: GraphCandidate): Offer | undefined => {
  const identified = identifiedBy(requested);
  return offers.find(({ candidate }) => identified(candidate));
};

/** The offered candidate a caller's one identifies. */
export const offeredAs = (evaluation: Evaluation, requested: GraphCandidate): GraphCandidate | undefined => offerOf(evaluation, requested)?.candidate;

const notOffered = ({ edge }: GraphCandidate) => `Candidate ${edge} is not offered by the current configuration`;

/** Why a movement cannot be taken now, if it cannot: held by an active invocation, then limited, then preceded by a required one. */
export function denialOf(evaluation: Evaluation, requested: GraphCandidate): MoveDenial | undefined {
  const offer = offerOf(evaluation, requested);
  if (!offer) return Object.freeze({ kind: "not-offered", reason: notOffered(requested) });
  if (offer.held) return offer.held;
  if (offer.candidate.limit !== undefined) return limited(offer.candidate.limit);
  return evaluation.permitted.includes(offer.candidate) ? undefined : requiredBy(evaluation.permitted[0]!);
}

export function refuse({ edge, source }: GraphCandidate, denial: MoveDenial): never {
  if (denial.kind === "not-offered") throw new Error(denial.reason);
  if (denial.kind === "unsupported") throw new Error(`Candidate ${edge} is not supported: ${denial.reason}`);
  throw new Error(`Candidate ${edge} at ${source} is not permitted while ${denial.description} is ${denial.kind === "constraint" ? "active" : "pending"}`);
}

/** Performs a movement the evaluated configuration permits, and verifies what that did to every active invocation. */
export function perform(evaluation: Evaluation, requested: GraphCandidate): Configuration {
  const denial = denialOf(evaluation, requested);
  if (denial) refuse(requested, denial);
  const { model, configuration: before } = evaluation;
  const { candidate, lifecycle } = offerOf(evaluation, requested)!;
  const after = applyLifecycle(before, lifecycle);
  assertArrivals(before, after, candidate.arrivals ?? []);
  return verifyInvocations({ model, before, candidate }, lifecycle.movement!, verifyLifecycle({ model, before, candidate }, lifecycle.movement!, after));
}

/**
 * What a movement relies on and changes, or would schedule. It answers for the current candidate the caller's one
 * identifies, found where that one is offered without evaluating the whole configuration, and refuses one the
 * configuration does not offer, as application does.
 */
export function footprintOf(model: GraphModel, configuration: Configuration, requested: GraphCandidate): Footprint {
  const source = originating(configuration, holdsOf(suspensionsOf(configuration))).find((item) => item.id === requested.source);
  const candidate = source && candidatesAt(model, configuration, source).flatMap((candidate) => arrivingCandidates({ model, before: configuration, candidate })).find(identifiedBy(requested));
  if (!candidate) throw new Error(notOffered(requested));
  const { reads, writes, scheduled } = authorizedLifecycle({ model, before: configuration, candidate }, movementOf(model, candidate));
  return { reads, writes: new Set([...writes, ...scheduled]) };
}
