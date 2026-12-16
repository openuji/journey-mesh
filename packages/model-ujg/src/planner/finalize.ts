// The end of a proposal and of a realization: outstanding obligations across sessions, where a frontier stops, and the
// evidence the core owns. It applies no step; it emits only what still waits for a checkpoint.
import type { JourneySourceReferences } from "@journey-mesh/execution-model";

import { unsupported } from "../errors.js";
import { journeyOccurrence, type OccurrenceId } from "../graph/configuration.js";
import { suspensionsOf } from "../graph/invocation.js";
import { collectionOf } from "../graph/model.js";
import { sameScope, scopeOf } from "../graph/position.js";
import type { Id } from "../modules/core.js";
import { flush, observe, recordUnobserved } from "./emit.js";
import { notReached } from "./evidence.js";
import { arrivalInAncestry, describeFrontier, movementFrontier, objectiveOf, sameFrontier, type Frontier } from "./frontier.js";
import type { ResolutionHistory } from "./history.js";
import {
  assertNoActiveInvocations, assertNoRequiredPending, configurationOf, emissionOf, recordDiscovered, reject,
  type Realization, type ReplayedInstruction
} from "./realization.js";
import type { ReplayedMove } from "./checks.js";
import { isSessionKey, sessionId, type ConcreteFrontier, type PathProposal } from "./resolver.js";
import { activeStep, assertScenarioWitnessed, assertStepsExhausted, eligibleMove, heldRequirements } from "./verify-scenario.js";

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

/** A claim on the collection the verifier stopped at adds what it asks of the members, which are recognized once. */
function widen({ trace }: Realization, claim?: ConcreteFrontier): void {
  const stopped = trace.frontier!;
  if (claim?.kind !== "arrival" || stopped.kind !== "arrival" || claim.collection !== stopped.collection) return;
  trace.frontier = { ...stopped, locators: [...new Set([...claim.locators, ...stopped.locators])] };
}

export function endProposal(run: Realization, claim?: ConcreteFrontier): void {
  if (run.trace.frontier) return widen(run, claim);
  if (claim === undefined) return finishProposal(run);
  assertFrontier(run, claim);
  run.trace.frontier = claim;
}

/**
 * Whether the session lacks `claimed` and has reason to ask for it: it is missing, it is the first thing missing on its
 * own way in, and an observation the session owes, a movement it may take or what its Step requires calls for it.
 */
function calledFor(run: Realization, id: string, claimed: Frontier): boolean {
  const configuration = configurationOf(run, id);
  const active = run.scenario?.sessions.get(id);
  const held = heldRequirements(run, id);
  const requirements = active ? held : claimed.kind === "selection" ? [] : [{ id: claimed.collection, collection: claimed.collection, locators: claimed.locators }];
  const arrivalAt = (...sources: OccurrenceId[]) => arrivalInAncestry(run.model, configuration, sources.map((source) => journeyOccurrence(configuration, source)), requirements);
  const staysAt = (collections: readonly Id[]) => [...configuration.journeys.values()].filter((stay) => collections.includes(collectionOf(run.model.graph, stay.vertex)?.id ?? ""));
  if (claimed.kind === "arrival") {
    const required = staysAt([...held.map((item) => item.collection), ...run.scenario?.authority.selected ?? []]);
    const sources = [...emissionOf(run, id).pendingObservations, ...run.kernel.permittedMoves(configuration).map((move) => move.source), ...required.map((stay) => stay.id)];
    return sources.some((source) => sameFrontier(arrivalAt(source), claimed));
  }
  if (claimed.kind === "objective") {
    const first = objectiveOf(run.model, run.kernel, configuration, requirements.filter((item) => item.collection === claimed.collection));
    const within = staysAt([claimed.collection]).filter((stay) => sameScope(scopeOf(configuration, stay), claimed.scope));
    return sameFrontier(first, claimed) && !arrivalAt(...within.map((stay) => stay.id));
  }
  const candidate = run.kernel.permittedMoves(configuration).find((item) => sameFrontier(movementFrontier(run.model, requirements, item), claimed) && !arrivalAt(item.source));
  if (candidate && active) eligibleMove(run, configuration, candidate, activeStep(run, id, candidate.edge));
  return candidate !== undefined;
}

/**
 * A claimed frontier ends a proposal where concrete information is missing, and it is recomputed here from the session
 * it names. What is missing elsewhere does not matter. The proposal is then unfinished: its observations, Steps and
 * requirements wait.
 */
function assertFrontier(run: Realization, frontier: ConcreteFrontier): void {
  const { session: key, ...claimed } = frontier;
  if (!isSessionKey(key)) return reject(run, "a frontier names a session of personaId and touchpointId");
  const id = sessionId(key);
  if (!run.sessions.has(id)) return reject(run, `ends at a ${claimed.kind} frontier in ${id}, which was never opened`);
  if (!calledFor(run, id, claimed)) {
    reject(run, `ends at a ${claimed.kind} frontier${claimed.kind === "selection" ? "" : ` of ${describeFrontier(claimed)}`}, but nothing ${id} owes, may take or requires lacks that information`);
  }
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
  if (run.completion === "reject-active-invocations") assertNoActiveInvocations(run, "ends");
  else recordActiveInvocations(run);
  if (run.scenario) {
    assertStepsExhausted(run);
    assertScenarioWitnessed(run);
  }
  for (const { configuration } of run.sessions.values()) recordDiscovered(run, configuration);
  flush(run);
  for (const id of run.sessions.keys()) recordUnobserved(run, id);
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
    scopeLeft: trace.scopeLeft,
    ...(disagreements.length ? { representationDisagreements: disagreements } : {}),
    ...(trace.conditionExcluded.length ? { conditionExcluded: trace.conditionExcluded } : {}),
    unverifiedRetention: trace.unverifiedRetention,
    ...(trace.unobserved.length ? { unobserved: trace.unobserved } : {}),
    ...(trace.activeInvocations.length ? { activeInvocations: trace.activeInvocations } : {}),
    notReached: notReached(model, trace.discovered)
  };
}

/** The result of a realization whose proposals have all ended; a frontier, if any, is the last one's. */
export function resultOf(run: Realization, proposals: readonly Pick<PathProposal, "name" | "evidence">[]): Replay {
  const moves = Object.freeze(run.trace.moves.map((item) => Object.freeze({ ...item })));
  const { frontier } = run.trace;
  const stoppedAt = frontier && emissionOf(run, sessionId(frontier.session)).last;
  return Object.freeze({
    instructions: Object.freeze(run.trace.instructions), moves, history: Object.freeze(run.trace.history),
    evidence: { ...resolverEvidence(run, proposals), ...ownEvidence(run) },
    ...(frontier ? { frontier } : {}), ...(stoppedAt ? { stoppedAt } : {})
  });
}
