// Harness adapters: each implementation behind the one question the acceptance suite and the differential harness
// ask. Measured apart from the implementations themselves.
import type { UjgModel } from "../../src/model/model.js";
import { candidateKey, type Candidate, type MoveRule } from "../../src/semantics/candidates.js";
import type { Configuration } from "../../src/semantics/configuration.js";
import { createKernel } from "../../src/semantics/kernel.js";
import { resolveMove } from "../../src/semantics/walk.js";
import { outcome, selectionKey, selectionOf, without, type Denial as TypedDenial } from "./delta.js";
import { kernelSupport } from "./harness.js";
import { createKernel9a } from "./kernel9a/kernel.js";
import { createPrimitives, stage9 as primitiveStage9, type Options } from "./primitives/kernel.js";
import { discover, judgeOf, type Denial, type Implementation, type Judge, type Support } from "./stage9a.js";
import { closure, constructs, typed, verdicts, type TypedRules } from "./typed/front.js";

type Apply = (before: Configuration, candidate: Candidate) => Configuration;
/** Evidence reconstructed from the before- and after-configurations, as the current walk does. */
const resolvedBy = (model: UjgModel, apply: Apply) => (before: Configuration, candidate: Candidate) => resolveMove(model, candidate, before, apply(before, candidate));

/** The production kernel at Stage 9: the reference of every comparison. */
export const production: Implementation = {
  name: "kernel",
  create(model) {
    const kernel = createKernel(model);
    return judgeOf(model, { ...kernel, resolve: resolvedBy(model, kernel.apply) });
  }
};

export const kernel9aWith = (rules?: readonly MoveRule[], name = "kernel-style"): Implementation => ({
  name,
  create(model) {
    const kernel = createKernel9a(model, rules);
    return judgeOf(model, { ...kernel, resolve: resolvedBy(model, kernel.apply) });
  }
});

export const primitivesWith = (options: Options = {}, name = "primitives"): Implementation =>
  ({ name, create: (model) => judgeOf(model, createPrimitives(model, options)) });

/**
 * The typed relational delta at the Stage 9a scope: without source-side cancellation and discard, and without the
 * construct restrictions the shared discovery decides; `cancelsInvocation` belongs to its Stage 9 rule set only.
 */
export const typedScope = {
  beyond: { closure: ["cancellation.source", "discard"], verdicts: ["local", "materialization", "composition", "entry", "nestedInvocation"] },
  stage9: ["cancelsInvocation"]
} as const satisfies Readonly<{ beyond: Readonly<{ closure: readonly (keyof typeof closure)[]; verdicts: readonly (keyof typeof verdicts)[] }>; stage9: readonly (keyof typeof verdicts)[] }>;

export const typedRulesAtStage9: TypedRules = { constructs, closure: without(closure, ...typedScope.beyond.closure), verdicts: without(verdicts, ...typedScope.beyond.verdicts) };
export const typedRulesAt9a: TypedRules = { ...typedRulesAtStage9, verdicts: without(typedRulesAtStage9.verdicts, ...typedScope.stage9) };

function typedDenial(denial: TypedDenial | undefined, offered: readonly Candidate[]): Denial | undefined {
  if (denial?.kind !== "required") return denial && (denial.kind === "constraint" ? { kind: denial.kind, scope: denial.scope } : { kind: denial.kind });
  return { kind: "required", required: candidateKey(offered.find((item) => selectionKey(item) === selectionKey(denial.candidate))!) };
}

/** The kernel's denial precedence over the typed lifecycle denial, construct support from discovery, and validation refusal. */
function typedPrecedence(lifecycle: Denial | undefined, construct: Support | undefined, refused: boolean): Denial | undefined {
  if (lifecycle?.kind === "not-offered" || lifecycle?.kind === "constraint") return lifecycle;
  if (construct) return { kind: "unsupported" };
  return lifecycle ?? (refused ? { kind: "not-offered" } : undefined);
}

/** The typed delta behind the shared question: construct support from discovery, validation problems refuse before application. */
export function typedJudge(model: UjgModel, rules: TypedRules): Judge {
  const front = typed(rules);
  return (before, candidate) => {
    const offered = discover(model, before);
    const own = offered.find((item) => candidateKey(item) === candidateKey(candidate));
    const result = outcome(front, model, before, selectionOf(candidate), offered.map(selectionOf));
    const construct = own && !own.supported ? kernelSupport(model, own.reason ?? "") : undefined;
    const support = construct ?? result.support;
    const refused = result.problems.length > 0 || result.derivation.verdicts.violation.length > 0;
    const denial = typedPrecedence(typedDenial(result.denial, offered), construct, refused);
    const verdict = { ...(support ? { support } : {}), ...(denial ? { denial } : {}), footprint: result.footprint };
    if (denial || !result.after) return verdict;
    const { removed, entered, retained, invocationReturn } = result.evidence!;
    return { ...verdict, move: { candidate, before, after: result.after, removed, entered, retained, ...(invocationReturn ? { invocationReturn } : {}) } };
  };
}

export const typedWith = (rules: TypedRules, name = "typed delta"): Implementation => ({ name, create: (model) => typedJudge(model, rules) });

export const kernel9a = kernel9aWith();
export const typedDelta = typedWith(typedRulesAt9a);
export const typedDeltaAtStage9 = typedWith(typedRulesAtStage9, "typed delta at Stage 9");
export const primitives = primitivesWith();
/** The same primitives under the Stage 9 restrictions, for exact parity with the production kernel. */
export const primitivesAtStage9 = primitivesWith({ restrictions: primitiveStage9 }, "primitives at Stage 9");

/** The three implementations compared at equal scope. */
export const implementations = { kernel9a, typedDelta, primitives } as const satisfies Record<string, Implementation>;
