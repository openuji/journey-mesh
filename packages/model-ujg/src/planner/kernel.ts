// The kernel of planning: Graph movement, with what guards each candidate and whether this binding can execute it. The
// Graph decides what is offered, permitted and performed; execution support is reported independently.
import type { GraphCandidate } from "../graph/candidates.js";
import type { Configuration, JourneyOccurrence } from "../graph/configuration.js";
import type { Footprint } from "../graph/footprint.js";
import { observableLeaves } from "../graph/invocation.js";
import { denialOf, evaluate, footprintOf, offeredAs, perform, refuse, type CompletionBlocker as GraphBlocker, type Evaluation, type MoveDenial } from "../graph/kernel.js";
import { openConfiguration, type OpenRef } from "../graph/scope.js";
import type { UjgModel } from "../model/model.js";
import { guarded, type GuardedCandidate } from "../modules/condition.js";
import { instructionFor, type MoveInstruction } from "./instructions.js";
import { executionProblem } from "./support.js";
import { representationInformation, type RepresentationInput, type Representation } from "../representation.js";

/**
 * A movement the Graph offers in the current configuration. A candidate is structural: it says nothing about whether
 * the movement is eligible at run time, and `supported` says only whether this binding can perform it.
 */
export type Candidate = Omit<GuardedCandidate, "limit"> & Readonly<{ supported: boolean; resolvable: boolean; reason?: string }>;

export type CompletionBlocker = GraphBlocker<Candidate>;

/** The kernel as resolvers see it: Graph discovery and legal movement over configurations. */
export type KernelView = Readonly<{
  readonly representation: Representation;
  open(open: OpenRef): Configuration;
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
  instruction(configuration: Configuration, candidate: Candidate): MoveInstruction;
}>;

export function createKernel(model: UjgModel, input: RepresentationInput = {}): SemanticKernel {
  const representation = representationInformation(model, input);
  const problemOf = (configuration: Configuration, candidate: GraphCandidate) => candidate.limit ?? executionProblem(model, configuration, candidate);
  const composed = (configuration: Configuration) => (candidate: GraphCandidate): Candidate => {
    const { limit: _limit, ...guard } = guarded(model.condition, candidate);
    const structure = { ...guard, resolvable: candidate.limit === undefined };
    const reason = problemOf(configuration, candidate);
    return Object.freeze(reason === undefined ? { ...structure, supported: true } : { ...structure, supported: false, reason });
  };
  /** The evaluated configuration, once it is established that `requested` can be taken there. */
  const permitting = (configuration: Configuration, requested: Candidate): Evaluation => {
    const state = evaluate(model.graph, configuration);
    const denial = denialOf(state, requested);
    return denial ? refuse(requested, denial) : state;
  };
  return Object.freeze({
    representation,
    open: (open) => openConfiguration(model.graph, open, representation.structure),
    candidates: (configuration) => Object.freeze(evaluate(model.graph, configuration).offered.map(composed(configuration))),
    permittedMoves: (configuration) => Object.freeze(evaluate(model.graph, configuration).permitted.map(composed(configuration))),
    completionBlocker(configuration) {
      const { blocker } = evaluate(model.graph, configuration);
      return blocker?.kind === "required" ? Object.freeze({ ...blocker, candidate: composed(configuration)(blocker.candidate) }) : blocker;
    },
    footprint: (configuration, candidate) => footprintOf(model.graph, configuration, candidate),
    observableLeaves,
    denialFor: (configuration, candidate) => denialOf(evaluate(model.graph, configuration), candidate),
    apply: (configuration, candidate) => perform(permitting(configuration, candidate), candidate),
    instruction: (configuration, candidate) => instructionFor(model.graph, configuration, offeredAs(permitting(configuration, candidate), candidate)!)
  } satisfies SemanticKernel);
}

/** Narrows an internal `SemanticKernel` to the resolver-facing `KernelView`. */
export function asKernelView(kernel: SemanticKernel): KernelView {
  return Object.freeze({
    representation: kernel.representation,
    open: kernel.open,
    candidates: kernel.candidates,
    permittedMoves: kernel.permittedMoves,
    completionBlocker: kernel.completionBlocker,
    footprint: kernel.footprint,
    apply: kernel.apply
  });
}
