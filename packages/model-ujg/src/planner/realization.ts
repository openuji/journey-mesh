// The state of one realization: what the experience is (each session's configuration), what completion and any Scenario
// authority ask of it, and what has been made of it (ExperienceTrace). The verifier, emitter and finalizer are
// functions over it, and share the obligations every one of them has to respect.
import type { JourneySourceReferences } from "@journey-mesh/execution-model";

import { unsupported } from "../errors.js";
import type { Configuration, OccurrenceId } from "../graph/configuration.js";
import type { UjgModel } from "../model/model.js";
import type { ConditionContext } from "../modules/condition.js";
import type { Id } from "../modules/core.js";
import type { Recognition } from "../modules/observability.js";
import type { ExperienceStep } from "../modules/scenario.js";
import type { ScenarioAuthority } from "./authority.js";
import type { ReplayedMove } from "./checks.js";
import type { HistoryRecord } from "./history.js";
import type { SemanticKernel } from "./kernel.js";
import type { CompletionMode, Resolver, SessionKey } from "./resolver.js";
import type { Targets } from "./targets.js";
import type { PlannedInstruction } from "./walk.js";

export type ReplayedInstruction = PlannedInstruction & Readonly<{
  session: SessionKey;
  references: JourneySourceReferences;
  opensEntry: boolean;
  /** The frame entry to open, when it is not the instruction's own entry. Only with `opensEntry`. */
  entryOpening?: Id;
  /** How the members it lies in or at are found, when it was emitted. */
  recognition: Recognition;
}>;

/**
 * What a session is, and what propagates with it: the identities in its configuration, how each is targeted, and which
 * requirements its stays met when their members were established. What was read to establish them is not kept.
 */
export type SessionState = { readonly key: SessionKey; configuration: Configuration; targets: Targets; readonly qualified: Set<string> };

/** The Scenario Step a session is in, as the verifier binds it from its own authority. */
export type SessionStep = {
  step: ExperienceStep;
  subjectOccurrence: OccurrenceId;
  context: ConditionContext;
  provenance: JourneySourceReferences;
  experienced: Set<OccurrenceId>;
  witnessed: Set<Id>;
};

export type ScenarioProgress = {
  readonly authority: ScenarioAuthority;
  nextStepIndex: number;
  readonly memberWitnesses: Set<Id>;
  readonly sessions: Map<string, SessionStep>;
};

/** What one session instance has emitted, and what it still owes its next checkpoint. */
export type SessionEmission = {
  /** Monotonic identity of this opened session configuration, incremented on every `open`. */
  readonly instance: number;
  /** The configuration at the last checkpoint. */
  observed?: Configuration;
  /** Active leaf Journey occurrences awaiting required observation at the next stable checkpoint. */
  readonly pendingObservations: Set<OccurrenceId>;
  /** Vertex occurrences observed since the last movement (avoids duplicates while keeping source confirmation). */
  readonly observedSinceMove: Set<OccurrenceId>;
  /** Vertex occurrences observed at least once, for `unobserved` evidence. */
  readonly everObserved: Set<OccurrenceId>;
  /** Indices into the trace's moves waiting for this session's next checkpoint. */
  pendingMoves: number[];
  provenance: JourneySourceReferences;
  /** The opening the session's next operation performs, set by an independent arrival. */
  opening?: Readonly<{ entry?: Id }>;
  /** The last thing the session did, an observation that waits for its member included. */
  last?: ReplayedInstruction;
};

type MutableReplayedMove = { -readonly [K in keyof ReplayedMove]: ReplayedMove[K] };

/** What was made of the experience, for local emission continuity, check providers and the finalizer's evidence. */
export type ExperienceTrace = {
  proposalIndex: number;
  proposal: string;
  nextSessionInstance: number;
  checkpoints: number;
  readonly sessions: Map<string, SessionEmission>;
  readonly instructions: ReplayedInstruction[];
  readonly history: HistoryRecord[];
  readonly moves: MutableReplayedMove[];
  readonly scopeLeft: string[];
  readonly conditionExcluded: string[];
  readonly seenExclusions: Set<string>;
  readonly unverifiedRetention: string[];
  readonly unobserved: string[];
  readonly seenUnobserved: Set<string>;
  readonly activeInvocations: string[];
  readonly discovered: Set<Id>;
};

export type Realization = Readonly<{
  model: UjgModel;
  kernel: SemanticKernel;
  resolver: string;
  /** The resolver and its effective policies, on every operation. */
  stamp: JourneySourceReferences;
  /** What the experience is right now. The kernel holds the concrete information of the relationship being resolved. */
  sessions: Map<string, SessionState>;
  completion: CompletionMode;
  /** The verifier's own Scenario progress, bound from its authority: no selector writes it. */
  scenario?: ScenarioProgress;
  trace: ExperienceTrace;
}>;

function stampOf(resolver: Pick<Resolver, "name" | "policies">): JourneySourceReferences {
  const policies = Object.entries(resolver.policies ?? {}).map(([slot, value]) => `${slot}=${value}`).sort();
  return { resolver: resolver.name, ...(policies.length ? { resolverPolicies: policies } : {}) };
}

export function beginRealization(
  model: UjgModel,
  resolver: Pick<Resolver, "name" | "policies">,
  kernel: SemanticKernel,
  authority?: ScenarioAuthority,
  completion: CompletionMode = "reject-active-invocations"
): Realization {
  const scenario = authority && { authority, nextStepIndex: 0, memberWitnesses: new Set<Id>(), sessions: new Map<string, SessionStep>() };
  return Object.freeze({
    model, kernel, resolver: resolver.name, stamp: stampOf(resolver),
    sessions: new Map(), completion, ...(scenario ? { scenario } : {}),
    trace: {
      proposalIndex: 0, proposal: "", nextSessionInstance: 0, checkpoints: 0, sessions: new Map(), instructions: [], history: [],
      moves: [], scopeLeft: [], conditionExcluded: [], seenExclusions: new Set(), unverifiedRetention: [], unobserved: [],
      seenUnobserved: new Set(), activeInvocations: [], discovered: new Set()
    }
  } satisfies Realization);
}

export const reject = (run: Realization, message: string): never => unsupported(`Resolver ${run.resolver} proposal ${run.trace.proposal}: ${message}`);

export const configurationOf = (run: Realization, id: string): Configuration => run.sessions.get(id)!.configuration;

export const emissionOf = (run: Realization, id: string): SessionEmission => run.trace.sessions.get(id)!;

/** Replay-derived movement provenance keys; never accepted from any resolver's step provenance. */
const derivedMoveKeys = { concrete: true, conditionPremises: true, guardCondition: true, conditionSets: true, eligibilityBasis: true } as const;

export function assertNoDerivedKeys(run: Realization, provenance: JourneySourceReferences | undefined): void {
  for (const key of Object.keys(provenance ?? {})) {
    if (Object.hasOwn(derivedMoveKeys, key)) reject(run, `provenance ${key} is replay-derived, not a resolver's`);
  }
}

/** Open sessions with an unfinished kernel blocker (a required continuation or an active scope constraint). */
export const sessionBlockers = (run: Realization) => [...run.sessions].flatMap(([id, { configuration }]) => {
  const blocker = run.kernel.completionBlocker(configuration);
  return blocker ? [{ id, blocker }] : [];
});

export function assertNoRequiredPending(run: Realization, action: string): void {
  const required = sessionBlockers(run).find((item) => item.blocker.kind === "required");
  if (required) reject(run, `${action} before ${required.blocker.description} in ${required.id}`);
}

export function assertNoActiveInvocations(run: Realization, action: string): void {
  const constrained = sessionBlockers(run).find((item) => item.blocker.kind === "constraint");
  if (constrained) reject(run, `${action} while ${constrained.blocker.description} is active in ${constrained.id}`);
}

export function recordDiscovered(run: Realization, configuration: Configuration): void {
  for (const item of run.kernel.candidates(configuration)) run.trace.discovered.add(item.edge);
}
