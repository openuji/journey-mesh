// The end of a proposal and of a realization: outstanding obligations across sessions, where a frontier stops, and the
// evidence the core owns. It applies no step; it emits only what still waits for a checkpoint.
import type { JourneySourceReferences } from "@journey-mesh/execution-model";

import { unsupported } from "../errors.js";
import { ancestry, journeyOccurrence, type Configuration, type JourneyOccurrence } from "../graph/configuration.js";
import { suspensionsOf } from "../graph/invocation.js";
import { collectionOf } from "../graph/model.js";
import { sameScope, scopeOf } from "../graph/position.js";
import { flush, leavesFor, observe, recordUnobserved, waitingItem } from "./emit.js";
import { notReached } from "./evidence.js";
import { arrivalInAncestry, describeFrontier, guardFrontier, locatorsOf, movementFrontier, objectiveOf, sameAddress, type Frontier } from "./frontier.js";
import type { ResolutionHistory } from "./history.js";
import {
  assertNoActiveInvocations, assertNoRequiredPending, configurationOf, emissionOf, recordDiscovered, reject,
  type Realization, type ReplayedInstruction
} from "./realization.js";
import type { ReplayedMove } from "./checks.js";
import { isSessionKey, sessionId, type ConcreteFrontier, type PathProposal } from "./resolver.js";
import { inSubject } from "./authority.js";
import { asKernelView } from "./kernel.js";
import type { Recognition } from "../modules/observability.js";
import { recognitionOf } from "./targets.js";
import type { MemberRequirement } from "./members.js";
import { activeStep, assertScenarioWitnessed, assertStepsExhausted, eligibleMove, requestRequirements, sessionRequirements } from "./verify-scenario.js";

export type Replay = Readonly<{
  instructions: readonly ReplayedInstruction[];
  moves: readonly ReplayedMove[];
  evidence: JourneySourceReferences;
  /** What each instruction did, kept so that a later resolution can show it continues this one. */
  history: ResolutionHistory;
  /** Present when the resolution ended where concrete information is missing: the path is a prefix, not a plan. */
  frontier?: ConcreteFrontier;
  /** The last thing the frontier's session did, which may be an observation that waits for the information. */
  stoppedAt?: ReplayedInstruction;
  /** With a frontier: how the members its session is in are targeted now, which the request for it is made with. */
  located?: Recognition;
}>;

/** Plan evidence keys the core owns; rejected from resolver proposals even when omitted from emitted output. */
const replayEvidenceKeys = { scopeLeft: true, conditionExcluded: true, unverifiedRetention: true, unobserved: true, activeInvocations: true, notReached: true, representationDisagreements: true } as const;

/** Ends a proposal, and returns the frontier it ends at: the claimed one, or the arrival that its end still owes. */
export function endProposal(run: Realization, claimed?: ConcreteFrontier): ConcreteFrontier | undefined {
  const frontier = claimed ?? finishProposal(run);
  if (frontier !== undefined) assertFrontier(run, frontier);
  return frontier;
}

/** What a claim is judged by: what a Scenario asks of its session, and without one only what the claim itself states. */
function judgedBy(run: Realization, id: string, claimed: Frontier): readonly MemberRequirement[] {
  if (run.scenario) return requestRequirements(run, id);
  return claimed.kind === "selection" ? [] : [{ id: claimed.collection, collection: claimed.collection, locators: claimed.locators }];
}

/** The unidentified stays something asks about: what waits to be observed, what moves are taken from, what a Step names. */
function arrivalsAskedFor(run: Realization, id: string, requirements: readonly MemberRequirement[]): readonly JourneyOccurrence[] {
  const configuration = configurationOf(run, id);
  const owed = leavesFor(run, id, emissionOf(run, id).pendingObservations);
  const sources = run.kernel.permittedMoves(configuration).map((candidate) => journeyOccurrence(configuration, candidate.source));
  const subject = run.scenario?.sessions.get(id)?.subjectOccurrence;
  const collections = new Set(requirements.map((item) => item.collection));
  const named = subject === undefined ? [] : [...configuration.journeys.values()].filter((stay) =>
    collections.has(collectionOf(run.model.graph, stay.vertex)?.id ?? "") && inSubject(configuration, stay, subject));
  return [...owed, ...sources, ...named];
}

/** Whether something requires these members to be recognized: an unmet requirement, or the guard of a permitted movement. */
function objectiveAskedFor(run: Realization, configuration: Configuration, id: string, claimed: Frontier, requirements: readonly MemberRequirement[]): boolean {
  const kernel = asKernelView(run.kernel);
  if (sameAddress(objectiveOf(run.model, kernel, configuration, requirements, run.sessions.get(id)!.qualified), claimed)) return true;
  return sameAddress(guardFrontier(run.model, kernel, configuration, run.kernel.permittedMoves(configuration), requirements), claimed);
}

function memberGapAskedFor(run: Realization, id: string, claimed: Frontier): boolean {
  const configuration = configurationOf(run, id);
  const requirements = judgedBy(run, id, claimed);
  if (claimed.kind === "objective") return objectiveAskedFor(run, configuration, id, claimed, requirements);
  return arrivalsAskedFor(run, id, requirements).some((stay) => sameAddress(arrivalInAncestry(run.model, configuration, [stay], requirements), claimed));
}

/** A movement's gap: the session is permitted, and a Scenario Step eligible, to take it from a stay that is identified. */
function assertMovementGap(run: Realization, id: string, claimed: Frontier): void {
  const configuration = configurationOf(run, id);
  const requirements = judgedBy(run, id, claimed);
  const candidate = run.kernel.permittedMoves(configuration).find((item) => sameAddress(movementFrontier(run.model, requirements, item), claimed));
  if (!candidate) return reject(run, `ends at a ${claimed.kind} frontier, but no permitted movement of ${id} lacks that information`);
  const before = arrivalInAncestry(run.model, configuration, [journeyOccurrence(configuration, candidate.source)], requirements);
  if (before) reject(run, `ends at a ${claimed.kind} frontier while ${before.kind} information of ${describeFrontier(before)} is missing first`);
  if (run.scenario?.sessions.has(id)) eligibleMove(run, configuration, candidate, activeStep(run, id, candidate.edge));
}

/** What a claim has its members matched against: all that the Step asks of them, and nothing that nothing asks. */
function assertLocators(run: Realization, id: string, claimed: Frontier): void {
  if (claimed.kind === "selection") return;
  const { collection, locators } = claimed;
  const asked = locatorsOf(run.model, collection, run.scenario ? sessionRequirements(run, id) : []);
  const allowed = locatorsOf(run.model, collection, judgedBy(run, id, claimed));
  if (asked.some((locator) => !locators.includes(locator)) || locators.some((locator) => !allowed.includes(locator))) {
    reject(run, `ends at a ${claimed.kind} frontier of ${describeFrontier(claimed)}, but does not name the locators its members are matched against`);
  }
}

/**
 * A frontier ends a proposal where concrete information is missing, and it is authorized here before anything is asked
 * for it: something must be owed, permitted or required that needs exactly that information. The proposal is then
 * unfinished: its observations, Steps and requirements wait for the information.
 */
function assertFrontier(run: Realization, frontier: ConcreteFrontier): void {
  const { session: key, ...claimed } = frontier;
  if (!isSessionKey(key)) return reject(run, "a frontier names a session of personaId and touchpointId");
  const id = sessionId(key);
  if (!run.sessions.has(id)) return reject(run, `ends at a ${claimed.kind} frontier in ${id}, which was never opened`);
  if (claimed.kind === "entering" || claimed.kind === "selection") assertMovementGap(run, id, claimed);
  else if (!memberGapAskedFor(run, id, claimed)) reject(run, `ends at a ${claimed.kind} frontier of ${describeFrontier(claimed)}, but nothing there asks for it`);
  assertLocators(run, id, claimed);
  ensureFrontierAnchor(run, id, claimed);
}

/** The leaves a page is read at for a gap, where the session has done nothing yet that says where. */
function anchorLeaves(run: Realization, configuration: Configuration, claimed: Frontier): readonly JourneyOccurrence[] {
  return run.kernel.observableLeaves(configuration).filter((leaf) => {
    if (claimed.kind === "arrival") {
      return ancestry(configuration, leaf.id).some((item) => item.entry === claimed.entry && item.vertex === claimed.vertex && sameScope(scopeOf(configuration, item), claimed.scope));
    }
    const scope = scopeOf(configuration, leaf);
    if (claimed.kind !== "objective") return leaf.vertex === claimed.source.vertex && leaf.member?.key === claimed.source.member && sameScope(scope, claimed.source.scope);
    return collectionOf(run.model.graph, leaf.vertex)?.id === claimed.collection && sameScope(scope, claimed.scope);
  });
}

/** When a multi-child open immediately hits a frontier before emitting anything, observe the frontier's own stay if it can be. */
function ensureFrontierAnchor(run: Realization, id: string, claimed: Frontier): void {
  const emission = emissionOf(run, id);
  if (emission.last || claimed.kind === "arrival") return;
  const matches = anchorLeaves(run, configurationOf(run, id), claimed);
  if (matches.length === 1) observe(run, id, emission.provenance, matches);
}

/** The last thing the frontier's session did; where it did nothing, the observation that waits at the frontier's stay. */
function stoppedAtFor(run: Realization, frontier: ConcreteFrontier): ReplayedInstruction | undefined {
  const id = sessionId(frontier.session);
  const { last } = emissionOf(run, id);
  if (last) return last;
  const [leaf] = anchorLeaves(run, configurationOf(run, id), frontier);
  return leaf && waitingItem(run, id, leaf);
}

/** What is left to observe and to require at the end: where an observation is owed, nothing is asserted past it. */
function finishProposal(run: Realization): ConcreteFrontier | undefined {
  const owed = flush(run);
  if (owed) return owed;
  assertNoRequiredPending(run, "ends");
  if (run.completion === "reject-active-invocations") assertNoActiveInvocations(run, "ends");
  else recordActiveInvocations(run);
  if (run.scenario) {
    assertStepsExhausted(run);
    assertScenarioWitnessed(run);
  }
  for (const { configuration } of run.sessions.values()) recordDiscovered(run, configuration);
  for (const id of run.sessions.keys()) recordUnobserved(run, id);
  return undefined;
}

function recordActiveInvocations(run: Realization): void {
  const entries = [...run.sessions].flatMap(([id, { configuration }]) =>
    suspensionsOf(configuration).map((suspension) => `${id}: ${suspension.description}`)
  ).sort();
  run.trace.activeInvocations.push(...entries);
}

/**
 * The proposals' evidence, the lists under one key concatenated in proposal order. Evidence belongs to its producer:
 * a resolver's explains its decisions and never takes a key of what the core derives itself.
 */
function resolverEvidence(run: Realization, proposals: readonly Pick<PathProposal, "name" | "evidence">[]): Record<string, string[]> {
  const evidence: Record<string, string[]> = {};
  for (const proposal of proposals) {
    run.trace.proposal = proposal.name;
    for (const [key, items] of Object.entries(proposal.evidence ?? {})) {
      if (Object.hasOwn(replayEvidenceKeys, key)) reject(run, `evidence ${key} is replay's own, not a resolver's`);
      if (!Array.isArray(items) || !items.every((item) => typeof item === "string")) reject(run, `evidence ${key} must be a list of strings`);
      evidence[key] = [...evidence[key] ?? [], ...items];
    }
  }
  return evidence;
}

function ownEvidence({ model, kernel, trace }: Realization): JourneySourceReferences {
  const { disagreements } = kernel.representation;
  return {
    scopeLeft: [...trace.scopeLeft],
    ...(disagreements.length ? { representationDisagreements: disagreements } : {}),
    ...(trace.conditionExcluded.length ? { conditionExcluded: [...trace.conditionExcluded] } : {}),
    unverifiedRetention: [...trace.unverifiedRetention],
    ...(trace.unobserved.length ? { unobserved: [...trace.unobserved] } : {}),
    ...(trace.activeInvocations.length ? { activeInvocations: [...trace.activeInvocations] } : {}),
    notReached: notReached(model, trace.discovered)
  };
}

/**
 * The result of a realization as it stands, ending at `frontier` if anything is missing. It is a copy: a realization
 * that goes on after the frontier changes nothing of it.
 */
export function resultOf(run: Realization, proposals: readonly Pick<PathProposal, "name" | "evidence" | "frontier">[], frontier = proposals.at(-1)?.frontier): Replay {
  const moves = Object.freeze(run.trace.moves.map((item) => Object.freeze({ ...item })));
  const stoppedAt = frontier && stoppedAtFor(run, frontier);
  const located = frontier && recognitionOf(run.sessions.get(sessionId(frontier.session))!.targets);
  return Object.freeze({
    instructions: Object.freeze([...run.trace.instructions]), moves, history: Object.freeze([...run.trace.history]),
    evidence: { ...resolverEvidence(run, proposals), ...ownEvidence(run) },
    ...(frontier ? { frontier, located } : {}), ...(stoppedAt ? { stoppedAt } : {})
  });
}
