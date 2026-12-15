// Neutral zero-src-edit instrumentation over the unchanged `SemanticKernel` / `KernelView` and
// `WalkPolicies` (`occurrenceOnce`, `roundRobin`). Every datum explicitly tags whether it was
// directly measured, inferred from the unchanged `graph/kernel.ts` / `scheduling.ts` formulas, or
// is an upper bound (for example when `assertNoConflict` short-circuits on the first conflict).
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { candidatesAt } from "../../src/graph/candidates.js";
import { activeJourneys, type Configuration } from "../../src/graph/configuration.js";
import { suspensionsOf } from "../../src/graph/invocation.js";
import type { UjgModel } from "../../src/model/model.js";
import { asKernelView, createKernel, type KernelView, type SemanticKernel } from "../../src/planner/kernel.js";
import { occurrenceOnce } from "../../src/planner/resolvers/scenario/progression.js";
import type { WalkPolicies } from "../../src/planner/resolvers/scenario/resolve.js";
import { roundRobin } from "../../src/planner/resolvers/scenario/scheduling.js";
import type { RepresentationInput } from "../../src/representation.js";

export type Provenance = "measured" | "inferred" | "upper-bound";

export type Datum = Readonly<{ value: number; provenance: Provenance; note?: string }>;

export const measured = (value: number, note?: string): Datum =>
  Object.freeze({ value, provenance: "measured", ...(note ? { note } : {}) });

export const inferred = (value: number, note?: string): Datum =>
  Object.freeze({ value, provenance: "inferred", ...(note ? { note } : {}) });

export const upperBound = (value: number, note?: string): Datum =>
  Object.freeze({ value, provenance: "upper-bound", ...(note ? { note } : {}) });

export type KernelCounts = Readonly<{
  open: Datum;
  candidatesCalls: Datum;
  permittedMovesCalls: Datum;
  completionBlockerCalls: Datum;
  footprintCalls: Datum;
  denialForCalls: Datum;
  applyCalls: Datum;
  takeCalls: Datum;
  /** Distinct `Configuration` references reaching `at()` inside `createKernel` (matches its `WeakMap` cache). */
  distinctConfigurationsEvaluated: Datum;
  /** Sum of `candidatesAt` lengths across `originating` active occurrences on each first-seen `Configuration`. */
  candidateEvaluations: Datum;
  /** Matches `graph/kernel.ts` `offersAt`, which invokes `authorizedLifecycle` once per `candidatesAt` entry. */
  lifecycleCalculations: Datum;
  /** `graph/lifecycle.ts` `outcomes()` calls `apply()` eagerly for unlimited candidates when `structure.arrivals` is non-empty. */
  eagerArrivalApplies: Datum;
}>;

export type InstrumentedKernel = Readonly<{
  kernel: SemanticKernel;
  view: KernelView;
  snapshot(): KernelCounts;
}>;

/** Wraps an unchanged `createKernel(model, input)` instance without mutating any production source. */
export function instrumentKernel(model: UjgModel, input: RepresentationInput = {}): InstrumentedKernel {
  const raw = createKernel(model, input);
  const seen = new WeakSet<Configuration>();
  let open = 0;
  let candidatesCalls = 0;
  let permittedMovesCalls = 0;
  let completionBlockerCalls = 0;
  let footprintCalls = 0;
  let denialForCalls = 0;
  let applyCalls = 0;
  let takeCalls = 0;
  let distinctConfigurationsEvaluated = 0;
  let candidateEvaluations = 0;
  let lifecycleCalculations = 0;
  let eagerArrivalApplies = 0;

  const observeEvaluation = (configuration: Configuration) => {
    if (seen.has(configuration)) return;
    seen.add(configuration);
    distinctConfigurationsEvaluated++;
    const suspended = new Set(suspensionsOf(configuration).map((item) => item.stay));
    const originating = activeJourneys(configuration).filter((item) => !suspended.has(item.vertexOccurrence));
    let offered = 0;
    let unlimited = 0;
    for (const source of originating) {
      for (const candidate of candidatesAt(model.graph, configuration, source)) {
        offered++;
        if (candidate.limit === undefined) unlimited++;
      }
    }
    candidateEvaluations += offered;
    lifecycleCalculations += offered;
    if (configuration.structure?.arrivals?.length) eagerArrivalApplies += unlimited;
  };

  const kernel: SemanticKernel = Object.freeze({
    representation: raw.representation,
    open(ref) { open++; return raw.open(ref); },
    candidates(configuration) { candidatesCalls++; observeEvaluation(configuration); return raw.candidates(configuration); },
    permittedMoves(configuration) { permittedMovesCalls++; observeEvaluation(configuration); return raw.permittedMoves(configuration); },
    completionBlocker(configuration) { completionBlockerCalls++; observeEvaluation(configuration); return raw.completionBlocker(configuration); },
    footprint(configuration, candidate) { footprintCalls++; observeEvaluation(configuration); return raw.footprint(configuration, candidate); },
    observableLeaves: (configuration) => raw.observableLeaves(configuration),
    denialFor(configuration, candidate) { denialForCalls++; observeEvaluation(configuration); return raw.denialFor(configuration, candidate); },
    apply(configuration, candidate) { applyCalls++; observeEvaluation(configuration); return raw.apply(configuration, candidate); },
    take(configuration, candidate) { takeCalls++; observeEvaluation(configuration); return raw.take(configuration, candidate); }
  });

  return Object.freeze({
    kernel,
    view: asKernelView(kernel),
    snapshot: (): KernelCounts => Object.freeze({
      open: measured(open),
      candidatesCalls: measured(candidatesCalls),
      permittedMovesCalls: measured(permittedMovesCalls),
      completionBlockerCalls: measured(completionBlockerCalls),
      footprintCalls: measured(footprintCalls),
      denialForCalls: measured(denialForCalls),
      applyCalls: measured(applyCalls),
      takeCalls: measured(takeCalls),
      distinctConfigurationsEvaluated: measured(distinctConfigurationsEvaluated),
      candidateEvaluations: inferred(candidateEvaluations, "derived from graph/kernel.ts:145 per first-seen Configuration"),
      lifecycleCalculations: inferred(lifecycleCalculations, "derived from graph/kernel.ts:135,146 per first-seen Configuration"),
      eagerArrivalApplies: upperBound(eagerArrivalApplies, "unlimited candidates when structure.arrivals is non-empty (graph/lifecycle.ts:147)")
    })
  });
}

export type PolicyCounts = Readonly<{
  progressionCalls: Datum;
  schedulingCalls: Datum;
  schedulingNonEmptyCalls: Datum;
  schedulingFootprintCalls: Datum;
  conflictChecks: Datum;
}>;

export type InstrumentedPolicies = Readonly<{
  policies: WalkPolicies;
  snapshot(): PolicyCounts;
}>;

/** Wraps `WalkPolicies` to record progression, scheduling, footprint and pairwise conflict checks. */
export function instrumentPolicies(base: WalkPolicies = { progression: occurrenceOnce, scheduling: roundRobin }): InstrumentedPolicies {
  let progressionCalls = 0;
  let schedulingCalls = 0;
  let schedulingNonEmptyCalls = 0;
  let schedulingFootprintCalls = 0;
  let conflictPairs = 0;
  let shortCircuited = false;

  const policies: WalkPolicies = {
    progression(configuration, offered, history, unresolvedReasons) {
      progressionCalls++;
      return base.progression(configuration, offered, history, unresolvedReasons);
    },
    scheduling(configuration, selected, history, footprintOf) {
      schedulingCalls++;
      if (selected.length > 0) schedulingNonEmptyCalls++;
      const pairs = (selected.length * (selected.length - 1)) / 2;
      const reader: typeof footprintOf = (cfg, candidate) => {
        schedulingFootprintCalls++;
        return footprintOf(cfg, candidate);
      };
      try {
        const picked = base.scheduling(configuration, selected, history, reader);
        conflictPairs += pairs;
        return picked;
      } catch (error) {
        // `roundRobin`'s `assertNoConflict` uses `findIndex` and exits on the first conflicting pair.
        conflictPairs += pairs;
        shortCircuited = true;
        throw error;
      }
    }
  };

  return Object.freeze({
    policies,
    snapshot: (): PolicyCounts => Object.freeze({
      progressionCalls: measured(progressionCalls),
      schedulingCalls: measured(schedulingCalls),
      schedulingNonEmptyCalls: measured(schedulingNonEmptyCalls),
      schedulingFootprintCalls: measured(schedulingFootprintCalls),
      conflictChecks: shortCircuited
        ? upperBound(conflictPairs, "assertNoConflict short-circuits on the first conflicting pair (scheduling.ts:37)")
        : inferred(conflictPairs, "sum of n*(n-1)/2 across assertNoConflict calls (scheduling.ts:36-37)")
    })
  });
}

export type WorkClass = "equivalent-work" | "less-or-different-work" | "baseline-blocked";

export type LocEntry = Readonly<{ file: string; raw: number; code: number }>;

/** Strip line and block comments (outside string/template quotes, minimally for metric accounting) and count non-blank lines. */
function countCodeLines(source: string): number {
  let out = "";
  let inBlock = false;
  let inLine = false;
  let quote: string | undefined;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (inLine) {
      if (ch === "\n") { inLine = false; out += "\n"; }
      continue;
    }
    if (inBlock) {
      if (ch === "*" && next === "/") { inBlock = false; i++; }
      else if (ch === "\n") out += "\n";
      continue;
    }
    if (quote) {
      out += ch;
      if (ch === "\\" && next !== undefined) { out += next; i++; }
      else if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === "/" && next === "/") { inLine = true; i++; continue; }
    if (ch === "/" && next === "*") { inBlock = true; i++; continue; }
    if (ch === "\"" || ch === "'" || ch === "`") quote = ch;
    out += ch;
  }
  return out.split("\n").filter((line) => line.trim().length > 0).length;
}

export async function countLoc(packageRoot: string, relativeFiles: readonly string[]): Promise<readonly LocEntry[]> {
  const entries = await Promise.all(relativeFiles.map(async (file) => {
    const text = await readFile(resolve(packageRoot, file), "utf8");
    const raw = text.length === 0 ? 0 : text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length;
    return Object.freeze({ file, raw, code: countCodeLines(text) });
  }));
  return Object.freeze(entries);
}

export const printMetricsEnabled = (): boolean => process.env.PRINT_SPIKE_METRICS === "1";

export const formatDatum = ({ value, provenance }: Datum): string =>
  provenance === "measured" ? `${value}` : provenance === "inferred" ? `${value}*` : `≤${value}`;
