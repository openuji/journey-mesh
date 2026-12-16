// The Resolver contract: a resolver, such as a coverage extension, proposes complete paths, and the core verifies every
// step of them, independently of who proposed it, before lowering or execution.
import type { JourneySourceReferences } from "@journey-mesh/execution-model";

import { isRecord } from "../errors.js";
import type { CandidateIdentity } from "../graph/candidates.js";
import type { OccurrenceId } from "../graph/configuration.js";
import type { OpenRef } from "../graph/scope.js";
import type { UjgModel } from "../model/model.js";
import type { Id } from "../modules/core.js";
import type { Frontier } from "./frontier.js";
import type { KernelView } from "./kernel.js";

/** The resolved model, read-only. It grows a narrower shape when a resolver outside this package needs one. */
export type ModelView = UjgModel;

/** Who performs a path: one configuration is kept per Persona and Touchpoint. */
export type SessionKey = Readonly<{ personaId: Id; touchpointId: Id }>;

/** What a resolution needs next, and whose session it is in. */
export type ConcreteFrontier = Readonly<{ session: SessionKey }> & Frontier;

/** Names a candidate of the session's current configuration. */
export type CandidateRef = CandidateIdentity;

/** Names one active, non-suspended State stay in a session for explicit observation. */
export type StayRef = Readonly<{ session: SessionKey; occurrence: OccurrenceId; vertex: Id; vertexOccurrence: OccurrenceId }>;

/** Explicit completion rule for active invocations at the end of an intended experience (not a normative Graph rule). */
export type CompletionMode = "reject-active-invocations" | "allow-active-invocations";

export const completionModes = { "reject-active-invocations": true, "allow-active-invocations": true } as const satisfies Record<CompletionMode, true>;

/** Planned resolver evidence keyed by string label; replay- and compiler-owned keys are rejected. */
export type PlannedEvidence = Readonly<Record<string, readonly string[]>>;

export type ProposedStep =
  /** Independent arrival: activate an entry for the session; its frame entry is opened once. */
  | Readonly<{ open: OpenRef & Readonly<{ session: SessionKey }>; provenance?: JourneySourceReferences }>
  /** Arrival by continuation at a subject already current in the session; its checkpoint belongs to this arrival. */
  | Readonly<{ arrive: Readonly<{ session: SessionKey; subject: Id }>; provenance?: JourneySourceReferences }>
  | Readonly<{ move: CandidateRef; session: SessionKey; provenance?: JourneySourceReferences }>
  /** Explicit observation of a designated active State stay without taking a movement. */
  | Readonly<{ observe: StayRef; provenance?: JourneySourceReferences }>;

export type PathProposal = Readonly<{
  /** Stable; recorded in operation provenance. */
  name: string;
  steps: readonly ProposedStep[];
  /**
   * Present when the steps end where concrete information is missing, not where the path is complete. It ends the
   * resolution: whoever acquires the information resolves again, and replay finishes this proposal at the frontier.
   */
  frontier?: ConcreteFrontier;
  /**
   * Planned policy evidence by key, such as alternatives the resolver left aside. Replay concatenates the lists under
   * one key over all proposals, in order, so no proposal's evidence replaces another's. A key replay or the compiler
   * records itself is rejected.
   */
  evidence?: PlannedEvidence;
}>;

export type ResolveInput = Readonly<{
  model: ModelView;
  kernel: KernelView;
  /** The journey item's `select`, if any. */
  selection?: string;
  /** Opaque to the host; validated and interpreted by the selected resolver. */
  options?: Readonly<Record<string, unknown>>;
}>;

/** Named policies by slot: a selection, or a resolver's effective values with its defaults applied. */
export type ResolverPolicies = Readonly<Record<string, string>>;

/** A resolver computes whole paths, as `focus/invocations` does. */
export interface Resolver {
  readonly name: string;
  /** The named policies this resolver resolves with; recorded in operation provenance. */
  readonly policies?: ResolverPolicies;
  resolve(input: ResolveInput): readonly PathProposal[];
  /**
   * This resolver with `policies` bound over its defaults, before it resolves anything. It rejects unknown slots and
   * values. A resolver without it has no policies and accepts none.
   */
  bind?(policies: ResolverPolicies): Resolver;
}

export const sessionId = (session: SessionKey) => `${session.personaId} ${session.touchpointId}`;

const isName = (value: unknown) => typeof value === "string" && value.length > 0;
/** Whether untrusted input names a session. */
export const isSessionKey = (value: unknown): value is SessionKey => isRecord(value) && isName(value.personaId) && isName(value.touchpointId);
