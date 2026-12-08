// The semantic kernel: which movements the Graph offers in a configuration, and what applying one does. It holds no
// policy: choosing among candidates belongs to the planner.
import { unsupported } from "../document.js";
import type { Id, UjgModel } from "../model/model.js";
import { candidateKey, compareCandidates, type Candidate, type MoveRule } from "./candidates.js";
import { emptyConfiguration, type Configuration } from "./configuration.js";
import { compositionRule } from "./rules/composition.js";
import { adjacencyRule, entryTransitionRule, stateCollectionRule } from "./rules/discovery.js";
import { exitContinuationRule } from "./rules/exit-continuation.js";
import { invocationRule } from "./rules/invocation.js";
import { transitionRule } from "./rules/transition.js";
import { activateComposite, activateRoot } from "./scope.js";

const rules: readonly MoveRule[] = [transitionRule, exitContinuationRule, compositionRule, invocationRule, entryTransitionRule, adjacencyRule, stateCollectionRule];

/** Every structural candidate of the active configuration, supported or not, in a stable order. */
export function candidates(model: UjgModel, configuration: Configuration): readonly Candidate[] {
  return Object.freeze(rules.flatMap((rule) => rule.candidates(model, configuration)).sort(compareCandidates).map((item) => Object.freeze(item)));
}

/** Applies a candidate that the current configuration offers and this binding supports. */
export function apply(model: UjgModel, configuration: Configuration, candidate: Candidate): Configuration {
  const key = candidateKey(candidate);
  if (!candidates(model, configuration).some((item) => candidateKey(item) === key)) throw new Error(`Candidate ${candidate.edge} is not offered by the current configuration`);
  if (!candidate.supported) throw new Error(`Candidate ${candidate.edge} is not supported: ${candidate.reason}`);
  const rule = rules.find((item) => item.rule === candidate.rule);
  if (!rule?.apply) throw new Error(`No rule applies ${candidate.rule} candidates`);
  return rule.apply(model, configuration, candidate);
}

/** What an independent arrival activates: a JourneyEntry, or a CompositeState no Journey owns, with child entries. */
export type OpenRef = Readonly<{ entry: Id; select?: Readonly<Record<Id, Id>> }>;

/** The kernel as resolvers see it: activation, candidates and application over configurations. */
export type KernelView = Readonly<{
  open(open: OpenRef): Configuration;
  candidates(configuration: Configuration): readonly Candidate[];
  apply(configuration: Configuration, candidate: Candidate): Configuration;
}>;

export function kernelView(model: UjgModel): KernelView {
  return Object.freeze({
    open(open: OpenRef) {
      const select = new Map(Object.entries(open.select ?? {}));
      if (model.entries.has(open.entry)) return activateRoot(model, emptyConfiguration, open.entry, select).configuration;
      if (model.vertices.get(open.entry)?.kind === "composite" && model.vertices.get(open.entry)!.journey === undefined) return activateComposite(model, emptyConfiguration, open.entry, select).configuration;
      return unsupported(`${open.entry} is neither a JourneyEntry nor a CompositeState outside every Journey; it cannot be opened`);
    },
    candidates: (configuration: Configuration) => candidates(model, configuration),
    apply: (configuration: Configuration, candidate: Candidate) => apply(model, configuration, candidate)
  });
}
