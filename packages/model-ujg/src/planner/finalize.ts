// The end of a proposal and of a realization: outstanding obligations across sessions, where a frontier stops, and the
// evidence the core owns. It applies no step; it emits only what still waits for a checkpoint.
import type { JourneySourceReferences } from "@journey-mesh/execution-model";

import { unsupported } from "../errors.js";
import type { OccurrenceId } from "../graph/configuration.js";
import { suspensionsOf } from "../graph/invocation.js";
import { collectionOf } from "../graph/model.js";
import { sameScope, scopeOf } from "../graph/position.js";
import { flush, observe, recordUnobserved } from "./emit.js";
import { notReached } from "./evidence.js";
import { describeFrontier, frontierOf, movementFrontier, sameFrontier, type Frontier } from "./frontier.js";
import type { ResolutionHistory } from "./history.js";
import {
  assertNoActiveInvocations, assertNoRequiredPending, configurationOf, emissionOf, recordDiscovered, reject,
  type Realization, type ReplayedInstruction
} from "./realization.js";
import type { ReplayedMove } from "./checks.js";
import { isSessionKey, sessionId, type ConcreteFrontier, type PathProposal } from "./resolver.js";
import { stepRequirements } from "./authority.js";
import { activeStep, assertScenarioWitnessed, assertStepsExhausted, eligibleMove } from "./verify-scenario.js";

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
}>;

/** Plan evidence keys the core owns; rejected from resolver proposals even when omitted from emitted output. */
const replayEvidenceKeys = { scopeLeft: true, conditionExcluded: true, unverifiedRetention: true, unobserved: true, activeInvocations: true, notReached: true, representationDisagreements: true } as const;

export function endProposal(run: Realization, frontier?: ConcreteFrontier): void {
  if (frontier !== undefined) assertFrontier(run, frontier);
  else finishProposal(run);
}

/**
 * A frontier ends a proposal where concrete information is missing, and it is recomputed here from the session it
 * names: the information must be missing there, nothing else may be missing before it, and a movement that lacks
 * information must be one the session is permitted, and a Scenario Step eligible, to take. The proposal is then
 * unfinished: its observations, Steps and requirements wait for the resolution that continues it.
 */
function assertFrontier(run: Realization, frontier: ConcreteFrontier): void {
  const { session: key, ...claimed } = frontier;
  if (!isSessionKey(key)) return reject(run, "a frontier names a session of personaId and touchpointId");
  const id = sessionId(key);
  if (!run.semantic.sessions.has(id)) return reject(run, `ends at a ${claimed.kind} frontier in ${id}, which was never opened`);
  const configuration = configurationOf(run, id);
  const scenario = run.selection.scenario;
  const active = scenario?.sessions.get(id);
  const requirements = active ? stepRequirements(run.model, active.step, scenario!.authority.members) : claimed.kind === "selection" ? [] : [{ id: claimed.collection, collection: claimed.collection, locators: claimed.locators }];
  const first = frontierOf(run.model, run.kernel, configuration, requirements);
  if (claimed.kind === "arrival" || claimed.kind === "objective") {
    if (!sameFrontier(first, claimed)) reject(run, `ends at a ${claimed.kind} frontier of ${describeFrontier(claimed)}, but ${first ? `${first.kind} information of ${describeFrontier(first)} is missing first` : "nothing is missing"}`);
    ensureFrontierAnchor(run, id, claimed);
    return;
  }
  if (first) reject(run, `ends at a ${claimed.kind} frontier while ${first.kind} information of ${describeFrontier(first)} is missing first`);
  const candidate = run.kernel.permittedMoves(configuration).find((item) => sameFrontier(movementFrontier(run.model, requirements, item), claimed));
  if (!candidate) return reject(run, `ends at a ${claimed.kind} frontier, but no permitted movement of ${id} lacks that information`);
  if (active) eligibleMove(run, configuration, candidate, activeStep(run, id, candidate.edge));
  ensureFrontierAnchor(run, id, claimed);
}

/** When a multi-child open immediately hits a frontier before emitting anything, anchor `stoppedAt` at the frontier's own stay. */
function ensureFrontierAnchor(run: Realization, id: string, claimed: Frontier): void {
  const emission = emissionOf(run, id);
  if (emission.last) return;
  const configuration = configurationOf(run, id);
  const matches = run.kernel.observableLeaves(configuration).filter((leaf) => {
    const scope = scopeOf(configuration, leaf);
    if (claimed.kind === "entering" || claimed.kind === "selection") {
      return leaf.vertex === claimed.source.vertex && leaf.member?.key === claimed.source.member && sameScope(scope, claimed.source.scope);
    }
    if (claimed.kind === "arrival") return leaf.entry === claimed.entry && leaf.vertex === claimed.vertex && sameScope(scope, claimed.scope);
    return collectionOf(run.model.graph, leaf.vertex)?.id === claimed.collection && sameScope(scope, claimed.scope);
  });
  if (matches.length === 1) observe(run, id, emission.provenance, matches);
}

function finishProposal(run: Realization): void {
  assertNoRequiredPending(run, "ends");
  if (run.selection.completion === "reject-active-invocations") assertNoActiveInvocations(run, "ends");
  else recordActiveInvocations(run);
  if (run.selection.scenario) {
    assertStepsExhausted(run);
    assertScenarioWitnessed(run);
  }
  for (const { configuration } of run.semantic.sessions.values()) recordDiscovered(run, configuration);
  flush(run);
  for (const id of run.semantic.sessions.keys()) recordUnobserved(run, id);
}

function recordActiveInvocations(run: Realization): void {
  const entries = [...run.semantic.sessions].flatMap(([id, { configuration }]) =>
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
    scopeLeft: trace.scopeLeft,
    ...(disagreements.length ? { representationDisagreements: disagreements } : {}),
    ...(trace.conditionExcluded.length ? { conditionExcluded: trace.conditionExcluded } : {}),
    unverifiedRetention: trace.unverifiedRetention,
    ...(trace.unobserved.length ? { unobserved: trace.unobserved } : {}),
    ...(trace.activeInvocations.length ? { activeInvocations: trace.activeInvocations } : {}),
    notReached: notReached(model, trace.discovered)
  };
}

/** A path that is complete has observed every stay it was owed: one still lacking its member cannot be planned. */
function assertIdentified({ trace }: Realization): void {
  const [waiting] = trace.awaiting;
  if (waiting?.kind === "state") unsupported(`Concrete member identity at ${waiting.vertex} is unresolved`);
}

/** The result of a realization whose proposals have all ended; a frontier, if any, is the last one's. */
export function resultOf(run: Realization, proposals: readonly Pick<PathProposal, "name" | "evidence" | "frontier">[]): Replay {
  const moves = Object.freeze(run.trace.moves.map((item) => Object.freeze({ ...item })));
  const frontier = proposals.at(-1)?.frontier;
  if (!frontier) assertIdentified(run);
  const stoppedAt = frontier && emissionOf(run, sessionId(frontier.session)).last;
  return Object.freeze({
    instructions: Object.freeze(run.trace.instructions), moves, history: Object.freeze(run.trace.history),
    evidence: { ...resolverEvidence(run, proposals), ...ownEvidence(run) },
    ...(frontier ? { frontier } : {}), ...(stoppedAt ? { stoppedAt } : {})
  });
}
