// Differential comparison at equal scope. On every corpus candidate an implementation's verdict must equal the
// production kernel's, except where Stage 9a deliberately differs: a candidate the kernel refuses only because it
// would cancel an invocation. There the footprint must still equal the kernel's, the movement must have the shape
// tmp/stage9a.md §5 prescribes, and every implementation must agree with every other.
import { isDeepStrictEqual } from "node:util";

import type { UjgModel } from "../../src/model/model.js";
import { candidateKey, type Candidate } from "../../src/semantics/candidates.js";
import { ancestry, nestedIn, type Configuration, type JourneyOccurrence, type OccurrenceId } from "../../src/semantics/configuration.js";
import { subtree } from "../../src/semantics/footprint.js";
import type { FixtureCorpus } from "./harness.js";
import type { Implementation, Judge, Verdict } from "./stage9a.js";

const sorted = (values: Iterable<string>) => [...values].sort();
const canonical = (configuration: Configuration | undefined) =>
  configuration && { journeys: [...configuration.journeys.entries()].sort(), composites: [...configuration.composites.entries()].sort(), next: configuration.next };

/** Everything two verdicts must agree on, by name. */
const facets = (verdict: Verdict) => ({
  support: verdict.support, denial: verdict.denial, reads: sorted(verdict.footprint.reads), writes: sorted(verdict.footprint.writes),
  after: canonical(verdict.move?.after), removed: verdict.move && sorted(verdict.move.removed), entered: verdict.move && sorted(verdict.move.entered),
  retained: verdict.move && sorted(verdict.move.retained), invocationReturn: verdict.move?.invocationReturn, rejectedAfterApplication: verdict.error !== undefined
});

export function verdictMismatches(expected: Verdict, actual: Verdict, only?: readonly (keyof ReturnType<typeof facets>)[]): string[] {
  const [left, right] = [facets(expected), facets(actual)];
  return (only ?? (Object.keys(left) as (keyof typeof left)[]))
    .filter((name) => !isDeepStrictEqual(left[name], right[name]))
    .map((name) => `${name}: ${JSON.stringify(left[name])} vs ${JSON.stringify(right[name])}`);
}

/** The Journey occurrences §5 says a departure from inside an invoked Journey leaves: the retained source's root scope and the invocation. */
function departingFrom(before: Configuration, source: OccurrenceId): ReadonlySet<OccurrenceId> {
  const invoked = ancestry(before, source).find((item) => item.invokedFrom !== undefined)!;
  const retained = [...before.journeys.values()].find((item) => item.vertexOccurrence === invoked.invokedFrom!.source)!;
  const root = ancestry(before, retained.id).at(-1)!;
  const scope = root.parentScope === undefined ? subtree(before, root) : nestedIn(before, root.parentScope).journeys;
  return new Set([...scope, ...subtree(before, invoked)]);
}

type Entry = NonNullable<ReturnType<UjgModel["entries"]["get"]>>;
/** A fresh occurrence entered as a non-invoked root at the destination entry. */
const freshRootAt = (entry: Entry, item: JourneyOccurrence) => item.journey === entry.journey && item.vertex === entry.state && item.entry === entry.id && !item.invokedFrom;

/** tmp/stage9a.md §5, read independently of every implementation: a supported departure from inside an invoked Journey. */
export function departureShape(model: UjgModel, before: Configuration, candidate: Candidate, verdict: Verdict): string[] {
  if (verdict.denial) return verdict.denial.kind === "unsupported" && verdict.support?.category !== "occupiedDestination" ? [`refused: ${JSON.stringify(verdict.support)}`] : [];
  if (!verdict.move) return [`not applied: ${verdict.error}`];
  const departing = departingFrom(before, candidate.source);
  const { after, removed, invocationReturn } = verdict.move;
  const roots = [...after.journeys.values()].filter((item) => !before.journeys.has(item.id) && item.parentScope === undefined);
  const stays = new Set([...after.journeys.values()].map((item) => item.vertexOccurrence));
  const failed = {
    [`removed ${sorted(removed)} instead of ${sorted(departing)}`]: !isDeepStrictEqual(sorted(removed), sorted(departing)),
    "an unrelated occurrence changed": [...before.journeys.values()].some((item) => !departing.has(item.id) && !isDeepStrictEqual(after.journeys.get(item.id), item)),
    "no single fresh root at the destination entry": roots.length !== 1 || !freshRootAt(model.entries.get(candidate.toEntry!)!, roots[0]),
    "an invocation return was recorded": invocationReturn !== undefined,
    "a dangling invocation origin": [...after.journeys.values()].some((item) => item.invokedFrom !== undefined && !stays.has(item.invokedFrom.source))
  };
  return Object.entries(failed).filter(([, failure]) => failure).map(([message]) => message);
}

/** Whether Stage 9a deliberately departs from the kernel on this candidate. */
const departsFromStage9 = (expected: Verdict) => expected.support?.category === "cancelsInvocation";

export type Parity = Readonly<{ candidates: number; deliberate: number; mismatches: readonly string[] }>;

/** Every implementation against the kernel's recorded verdicts, and the deliberate Stage 9a differences against §5 and each other. */
export function parityAtStage9a(reference: Implementation, implementations: readonly Implementation[], corpus: readonly FixtureCorpus[], limit = Infinity): Parity {
  const mismatches: string[] = [];
  let candidates = 0, deliberate = 0;
  for (const { fixture, model, visits } of corpus) {
    const judges: readonly (readonly [string, Judge])[] = implementations.map((item) => [item.name, item.create(model)]);
    const kernel = reference.create(model);
    for (const visit of visits) for (const candidate of visit.offered) {
      if (mismatches.length >= limit) return { candidates, deliberate, mismatches };
      candidates++;
      const expected = kernel(visit.configuration, candidate);
      const key = `${fixture} #${visit.index} ${candidateKey(candidate).replaceAll("\u0000", " ")}`;
      const verdicts = judges.map(([name, judge]) => [name, judge(visit.configuration, candidate)] as const);
      if (!departsFromStage9(expected)) {
        for (const [name, actual] of verdicts) mismatches.push(...verdictMismatches(expected, actual).map((item) => `${name} ${key}: ${item}`));
        continue;
      }
      deliberate++;
      for (const [name, actual] of verdicts) {
        mismatches.push(...[...verdictMismatches(expected, actual, ["reads", "writes"]), ...departureShape(model, visit.configuration, candidate, actual)].map((item) => `${name} ${key}: ${item}`));
        mismatches.push(...verdictMismatches(verdicts[0][1], actual).map((item) => `${name} disagrees with ${verdicts[0][0]} on ${key}: ${item}`));
      }
    }
  }
  return { candidates, deliberate, mismatches };
}

/** The failures of a check; a check that throws fails as surely as one that answers wrongly. */
export function attempt(run: () => readonly string[]): readonly string[] {
  try { return run(); } catch (error) { return [`throws: ${error instanceof Error ? error.message : String(error)}`]; }
}

/** Milliseconds one implementation takes to judge every candidate of the corpus, best of three runs. */
export function timeOver(implementation: Implementation, corpus: readonly FixtureCorpus[]): number {
  const once = () => {
    const started = performance.now();
    for (const { model, visits } of corpus) {
      const judge = implementation.create(model);
      for (const visit of visits) for (const candidate of visit.offered) judge(visit.configuration, candidate);
    }
    return performance.now() - started;
  };
  return Math.round(Math.min(once(), once(), once()));
}

/** An implementation against the kernel's verdicts with nothing deliberately different: Stage 9 parity. */
export function parityAtStage9(reference: Implementation, implementation: Implementation, corpus: readonly FixtureCorpus[], limit = Infinity): readonly string[] {
  const mismatches: string[] = [];
  for (const { fixture, model, visits } of corpus) {
    const [kernel, judge] = [reference.create(model), implementation.create(model)];
    for (const visit of visits) for (const candidate of visit.offered) {
      if (mismatches.length >= limit) return mismatches;
      const key = `${fixture} #${visit.index} ${candidateKey(candidate).replaceAll("\u0000", " ")}`;
      mismatches.push(...verdictMismatches(kernel(visit.configuration, candidate), judge(visit.configuration, candidate)).map((item) => `${key}: ${item}`));
    }
  }
  return mismatches;
}
