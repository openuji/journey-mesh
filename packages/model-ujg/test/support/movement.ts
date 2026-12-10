// What application hands to Graph authorization and integrity verification: the movement a candidate's rule states.
import type { UjgModel } from "../../src/model/model.js";
import type { Candidate } from "../../src/semantics/candidates.js";
import type { Configuration } from "../../src/semantics/configuration.js";
import { defaultRules } from "../../src/semantics/kernel.js";
import type { Movement } from "../../src/semantics/movement.js";

export function statedMovement(model: UjgModel, before: Configuration, candidate: Candidate): Movement | undefined {
  const rule = defaultRules.find((item) => item.rule === candidate.rule)!;
  return rule.executable ? rule.movement(model, before, candidate) : undefined;
}
