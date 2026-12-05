// The semantic kernel: which movements the Graph offers in a configuration, and what applying one does. It holds no
// policy: choosing among candidates belongs to the planner.
import type { UjgModel } from "../model/model.js";
import { candidateKey, compareCandidates, type Candidate, type MoveRule } from "./candidates.js";
import type { Configuration } from "./configuration.js";
import { compositionRule } from "./rules/composition.js";
import { adjacencyRule, entryTransitionRule, stateCollectionRule } from "./rules/discovery.js";
import { exitContinuationRule } from "./rules/exit-continuation.js";
import { transitionRule } from "./rules/transition.js";

const rules: readonly MoveRule[] = [transitionRule, exitContinuationRule, compositionRule, entryTransitionRule, adjacencyRule, stateCollectionRule];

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
