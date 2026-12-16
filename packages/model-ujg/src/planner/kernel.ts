// The kernel of planning: Graph movement, with what guards each candidate and whether this binding can execute it. The
// Graph decides what is offered, permitted and performed; execution support is reported independently.
import type { GraphCandidate } from "../graph/candidates.js";
import type { Configuration, JourneyOccurrence } from "../graph/configuration.js";
import type { Footprint } from "../graph/footprint.js";
import { observableLeaves } from "../graph/invocation.js";
import { denialOf, evaluate, footprintOf, offeredAs, perform, type CompletionBlocker as GraphBlocker, type MoveDenial } from "../graph/kernel.js";
import { openConfiguration, type OpenRef } from "../graph/scope.js";
import type { UjgModel } from "../model/model.js";
import { guarded, type GuardedCandidate } from "../modules/condition.js";
import { resolveMove, type ResolvedMove } from "./walk.js";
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
  take(configuration: Configuration, candidate: Candidate): ResolvedMove;
}>;

export function createKernel(model: UjgModel, input: RepresentationInput = {}): SemanticKernel {
  const representation = representationInformation(model, input);
  const composed = (configuration: Configuration, candidate: GraphCandidate): Candidate => {
    const { limit, ...guard } = guarded(model.condition, candidate);
    const reason = limit ?? executionProblem(model, configuration, candidate);
    return Object.freeze({ ...guard, resolvable: limit === undefined, supported: reason === undefined, ...(reason === undefined ? {} : { reason }) });
  };
  const evaluated = (configuration: Configuration) => {
    const evaluation = evaluate(model.graph, configuration, representation.structure);
    const { offered, permitted, blocker } = evaluation;
    const candidates = new Map(offered.map((candidate) => [candidate, composed(configuration, candidate)]));
    const canonical = (candidate: GraphCandidate) => candidates.get(candidate)!;
    return {
      evaluation, canonical, candidates: Object.freeze([...candidates.values()]), permitted: Object.freeze(permitted.map(canonical)),
      blocker: blocker?.kind === "required" ? Object.freeze({ ...blocker, candidate: canonical(blocker.candidate) }) : blocker
    };
  };
  // A configuration never changes, so it is evaluated once. Replay opens its own, and shares none with a resolver.
  const evaluations = new WeakMap<Configuration, ReturnType<typeof evaluated>>();
  const at = (configuration: Configuration) => {
    const known = evaluations.get(configuration) ?? evaluated(configuration);
    evaluations.set(configuration, known);
    return known;
  };
  return Object.freeze({
    representation,
    open: (open) => openConfiguration(model.graph, open, representation.structure),
    candidates: (configuration) => at(configuration).candidates,
    permittedMoves: (configuration) => at(configuration).permitted,
    completionBlocker: (configuration) => at(configuration).blocker,
    footprint: (configuration, candidate) => footprintOf(at(configuration).evaluation, candidate),
    observableLeaves,
    denialFor: (configuration, candidate) => denialOf(at(configuration).evaluation, candidate),
    apply: (configuration, candidate) => perform(at(configuration).evaluation, candidate),
    take(configuration, candidate) {
      const { evaluation, canonical } = at(configuration);
      const after = perform(evaluation, candidate);
      return resolveMove(model, canonical(offeredAs(evaluation, candidate)!), configuration, after);
    }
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
