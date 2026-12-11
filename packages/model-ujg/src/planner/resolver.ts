// The resolver interface (Amendment A1, D9). A resolver only proposes paths. The core replays every proposed step
// through the kernel, rejects any move that is not a current, supported candidate, adds the checkpoints and lowers.
import type { JourneySourceReferences } from "@journey-mesh/execution-model";

import type { Id, UjgModel } from "../model/model.js";
import { candidateKey, type Candidate } from "../semantics/candidates.js";
import type { OccurrenceId } from "../semantics/configuration.js";
import type { ConcreteObjective } from "../semantics/witness.js";
import type { KernelView, OpenRef } from "../semantics/kernel.js";

export type { Footprint } from "../semantics/footprint.js";
export type { CompletionBlocker, KernelView, OpenPosition, OpenRef } from "../semantics/kernel.js";

/** The resolved model, read-only. It grows a narrower shape when a resolver outside this package needs one. */
export type ModelView = UjgModel;

/** Who performs a path: one configuration is kept per Persona and Touchpoint. */
export type SessionKey = Readonly<{ personaId: Id; touchpointId: Id }>;

/** Names a candidate of the session's current configuration. */
export type CandidateRef = Readonly<Pick<Candidate, "rule" | "edge" | "source"> & { direction?: Candidate["direction"]; child?: OccurrenceId; concreteKey?: string }>;

export type ProposedStep =
  /** Independent arrival: activate an entry for the session; its frame entry is opened once. */
  | Readonly<{ open: OpenRef & Readonly<{ session: SessionKey }>; provenance?: JourneySourceReferences }>
  /** Arrival by continuation at a subject already current in the session; its checkpoint belongs to this arrival. */
  | Readonly<{ arrive: Readonly<{ session: SessionKey; subject: Id }>; provenance?: JourneySourceReferences }>
  | Readonly<{ move: CandidateRef; session: SessionKey; provenance?: JourneySourceReferences }>;

export type PathProposal = Readonly<{
  /** Stable; recorded in operation provenance. */
  name: string;
  steps: readonly ProposedStep[];
  /**
   * Planned policy evidence by key, such as alternatives the resolver left aside. Replay concatenates the lists under
   * one key over all proposals, in order, so no proposal's evidence replaces another's. A key replay or the compiler
   * records itself is rejected.
   */
  evidence?: Readonly<Record<string, readonly string[]>>;
}>;

export type ResolveInput = Readonly<{
  model: ModelView;
  kernel: KernelView;
  /** Independently requested expectation for an inspection. */
  objective?: ConcreteObjective;
  /** The journey item's `select`, if any. */
  selection?: string;
}>;

/** Named policies by slot: a selection, or a resolver's effective values with its defaults applied. */
export type ResolverPolicies = Readonly<Record<string, string>>;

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

export const candidateRef = (candidate: Candidate): CandidateRef => ({
  rule: candidate.rule, edge: candidate.edge, source: candidate.source,
  ...(candidate.concrete && { concreteKey: candidateKey(candidate) }),
  ...(candidate.direction ? { direction: candidate.direction } : {}), ...(candidate.child ? { child: candidate.child } : {})
});

export const refersTo = (ref: CandidateRef, candidate: Candidate) =>
  ref.rule === candidate.rule && ref.edge === candidate.edge && ref.source === candidate.source && ref.direction === candidate.direction && ref.child === candidate.child
  && ref.concreteKey === (candidate.concrete ? candidateKey(candidate) : undefined);
