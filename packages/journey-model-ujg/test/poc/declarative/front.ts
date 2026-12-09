// The declarative front-end: project relations, evaluate the rule data to a fixpoint, read the delta and verdicts.
import { deltaVocabulary, factsOf, intentVocabulary, verdictVocabulary, type FrontEnd } from "../delta.js";
import { graphRelations, project, runtimeRelations } from "../relations.js";
import { evaluate, load, parseRule } from "./engine.js";
import { stage9Rules, type RuleSet } from "./rules.js";

/** Declared relations: projected, intent, delta and verdict vocabularies, plus every relation a reference rule set derives. */
export function signatureOf(reference: RuleSet): Readonly<Record<string, readonly string[]>> {
  const derived = Object.entries(reference).map(([name, text]) => parseRule(name, text).head);
  return {
    ...Object.fromEntries(derived.map((head) => [head.relation, head.terms])),
    ...graphRelations, ...runtimeRelations, ...intentVocabulary, ...deltaVocabulary, ...verdictVocabulary
  };
}

/**
 * A declarative front-end over `rules`. `reference` declares derived relations, so a rule set missing the only rule
 * of a relation (a mutant) still loads and reads that relation as empty.
 */
export function declarative(rules: RuleSet = stage9Rules, reference: RuleSet = rules): FrontEnd {
  const program = load(rules, signatureOf(reference));
  return {
    name: "declarative",
    derive(model, configuration, selection) {
      const result = evaluate(program, project(model, configuration, selection));
      return {
        delta: factsOf(deltaVocabulary, (kind) => result.facts.get(kind)),
        verdicts: factsOf(verdictVocabulary, (kind) => result.facts.get(kind)),
        iterations: result.iterations,
        facts: result.derived
      };
    }
  };
}
