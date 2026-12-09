// The functional scope the three Stage 9a implementations are compared at (tmp/stage9a.md §4–§8), the one question
// the acceptance suite and the differential harness ask each of them, and the construct-level discovery the
// implementations without their own rule set share. Source-side cancellation, nested invocation and deferred
// continuation discard are outside this scope for all three.
import type { ModelEntryTransition, UjgModel } from "../../src/model/model.js";
import { candidateKey, compareCandidates, entryCandidates, type Candidate } from "../../src/semantics/candidates.js";
import type { Configuration, JourneyOccurrence, OccurrenceId } from "../../src/semantics/configuration.js";
import type { Footprint } from "../../src/semantics/footprint.js";
import { defaultRules, type MoveDenial } from "../../src/semantics/kernel.js";
import { outgoingRule } from "../../src/semantics/rules/outgoing.js";
import type { ResolvedMove } from "../../src/semantics/walk.js";
import { kernelSupport } from "./harness.js";

/** A binding restriction as the parity oracle reads it from a kernel reason. */
type KernelSupport = ReturnType<typeof kernelSupport>;
export type Support = Readonly<{ category: KernelSupport["category"]; occurrences: readonly string[]; edges: readonly string[] }>;
/** A denial reduced to what the kernel's callers act on. */
export type Denial = Readonly<{ kind: MoveDenial["kind"]; scope?: OccurrenceId; required?: string }>;
/** Everything an implementation says about one offered candidate in one configuration. */
export type Verdict = Readonly<{ support?: Support; denial?: Denial; footprint: Footprint; move?: ResolvedMove; error?: string }>;
export type Judge = (configuration: Configuration, candidate: Candidate) => Verdict;
export type Implementation = Readonly<{ name: string; create(model: UjgModel): Judge }>;

/** The kernel-shaped surface of an implementation with its own rule set; `resolve` applies a candidate with its evidence. */
export type KernelLike = Readonly<{
  candidates(configuration: Configuration): readonly Candidate[];
  denialFor(configuration: Configuration, candidate: Candidate): MoveDenial | undefined;
  footprint(configuration: Configuration, candidate: Candidate): Footprint;
  resolve(configuration: Configuration, candidate: Candidate): ResolvedMove;
}>;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function denialOf(denial: MoveDenial | undefined): Denial | undefined {
  if (!denial) return undefined;
  if (denial.kind === "constraint") return { kind: denial.kind, scope: denial.scope };
  return denial.kind === "required" ? { kind: denial.kind, required: candidateKey(denial.candidate) } : { kind: denial.kind };
}

/** The verdict of a kernel-shaped implementation: its own support, denial and footprint, and the move unless denied. */
export function judgeOf(model: UjgModel, kernel: KernelLike): Judge {
  return (configuration, candidate) => {
    const own = kernel.candidates(configuration).find((item) => candidateKey(item) === candidateKey(candidate));
    const denial = denialOf(kernel.denialFor(configuration, candidate));
    const verdict = {
      ...(own && !own.supported ? { support: kernelSupport(model, own.reason ?? "") } : {}), ...(denial ? { denial } : {}),
      footprint: kernel.footprint(configuration, candidate)
    };
    if (denial) return verdict;
    try { return { ...verdict, move: kernel.resolve(configuration, candidate) }; } catch (error) { return { ...verdict, error: message(error) }; }
  };
}

/** Restrictions of the OutgoingTransition construct itself; lifecycle restrictions belong to each implementation. */
const outgoingConstruct = (source: JourneyOccurrence, edge: ModelEntryTransition): string | undefined => {
  if (edge.toEntry === undefined) return `${edge.id} at ${source.id}: OutgoingTransition with EntrySelector is not supported`;
  return edge.command === undefined ? `${edge.id} at ${source.id}: an OutgoingTransition without a Command is not supported` : undefined;
};

/** Structural candidates with construct-level support: the kernel's rules, its OutgoingTransitions without lifecycle restrictions. */
export const discover = (model: UjgModel, configuration: Configuration): readonly Candidate[] => [
  ...defaultRules.filter((rule) => rule !== outgoingRule).flatMap((rule) => rule.candidates(model, configuration)),
  ...entryCandidates(model, configuration, "outgoing", "entry-transition", outgoingConstruct)
].sort(compareCandidates);
