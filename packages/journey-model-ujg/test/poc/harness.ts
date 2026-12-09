// The differential harness. The corpus is built mechanically: every openable JourneyEntry and unowned root
// CompositeState of every semantic and executable fixture, explored by permitted moves to a bounded depth. At each
// visited configuration every offered candidate, denied or unsupported included, is compared with the kernel.
import { readdirSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { loadUjgDocumentGraph } from "../../src/index.js";
import { buildUjgModel } from "../../src/model/build.js";
import type { Id, UjgModel } from "../../src/model/model.js";
import { candidateKey, type Candidate } from "../../src/semantics/candidates.js";
import type { Configuration, OccurrenceId } from "../../src/semantics/configuration.js";
import { conflicts, subtree, type Footprint } from "../../src/semantics/footprint.js";
import { createKernel, type MoveDenial, type SemanticKernel } from "../../src/semantics/kernel.js";
import { checkpoint, resolveMove } from "../../src/semantics/walk.js";
import { observableLeaves, outcome, selectionKey, selectionOf, type FrontEnd, type Outcome, type RestrictionCategory } from "./delta.js";

export const fixtureDirectories = ["semantics", "executable"] as const;
export const depthBound = 8;

/** Every fixture of the mechanical corpus. */
export const corpusFixtures = (): readonly URL[] => fixtureDirectories.flatMap((directory) => {
  const folder = new URL(`../fixtures/ed/${directory}/`, import.meta.url);
  return readdirSync(folder).sort().map((file) => new URL(file, folder));
});

export const loadModel = async (fixture: URL): Promise<UjgModel> => buildUjgModel(await loadUjgDocumentGraph(fixture));

type KernelView = Readonly<{ denial?: MoveDenial; footprint: Footprint; after?: Configuration; error?: string }>;
export type Visit = Readonly<{ index: number; configuration: Configuration; offered: readonly Candidate[]; kernel: ReadonlyMap<string, KernelView> }>;
export type FixtureCorpus = Readonly<{ fixture: string; model: UjgModel; kernel: SemanticKernel; openings: number; skipped: readonly string[]; visits: readonly Visit[] }>;

const configurationKey = (configuration: Configuration) => JSON.stringify([[...configuration.journeys.values()], [...configuration.composites.values()], configuration.next]);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function kernelView(kernel: SemanticKernel, configuration: Configuration, candidate: Candidate): KernelView {
  const denial = kernel.denialFor(configuration, candidate);
  const footprint = kernel.footprint(configuration, candidate);
  if (denial) return { denial, footprint };
  try { return { footprint, after: kernel.apply(configuration, candidate) }; }
  catch (error) { return { footprint, error: message(error) }; }
}

function openings(model: UjgModel): Id[] {
  const roots = [...model.vertices.values()].filter((vertex) => vertex.kind === "composite" && vertex.journey === undefined).map((vertex) => vertex.id);
  return [...model.entries.keys(), ...roots];
}

/** Breadth-first exploration by permitted moves to `depthBound`, recording the kernel's view of every offered candidate. */
function explore(kernel: SemanticKernel, starts: readonly Configuration[]): { visits: Visit[]; skipped: string[] } {
  const seen = new Set<string>(), visits: Visit[] = [], skipped: string[] = [];
  let frontier = [...starts];
  for (let depth = 0; depth <= depthBound && frontier.length; depth++) {
    const next: Configuration[] = [];
    for (const configuration of frontier.filter((item) => !seen.has(configurationKey(item)))) {
      seen.add(configurationKey(configuration));
      try {
        const offered = kernel.candidates(configuration);
        const views = new Map(offered.map((candidate) => [candidateKey(candidate), kernelView(kernel, configuration, candidate)]));
        visits.push({ index: visits.length, configuration, offered, kernel: views });
        next.push(...[...views.values()].flatMap((view) => (view.after ? [view.after] : [])));
      } catch (error) { skipped.push(`configuration: ${message(error)}`); }
    }
    frontier = next;
  }
  return { visits, skipped };
}

/** A model's corpus explored from given start configurations, such as hand-built ones the openings cannot reach. */
export function exploreFrom(fixture: string, model: UjgModel, starts: readonly Configuration[], skipped: readonly string[] = []): FixtureCorpus {
  const kernel = createKernel(model);
  const explored = explore(kernel, starts);
  return { fixture, model, kernel, openings: starts.length, skipped: [...skipped, ...explored.skipped], visits: explored.visits };
}

export async function buildCorpus(fixtures: readonly URL[] = corpusFixtures()): Promise<readonly FixtureCorpus[]> {
  const corpus: FixtureCorpus[] = [];
  for (const fixture of fixtures) {
    const model = await loadModel(fixture);
    const kernel = createKernel(model);
    const starts: Configuration[] = [], skipped: string[] = [];
    for (const entry of openings(model)) {
      try { starts.push(kernel.open({ entry })); } catch (error) { skipped.push(`${entry}: ${message(error)}`); }
    }
    corpus.push(exploreFrom(fixture.pathname.split("/").slice(-2).join("/"), model, starts, skipped));
  }
  return corpus;
}

/** The kernel's diagnostic categories, recognized in its reason strings: the parity oracle's reading of the kernel. */
const kernelCategories: ReadonlyArray<readonly [RegExp, RestrictionCategory]> = [
  [/from inside active invocation/, "nestedInvocation"], [/with EntrySelector/, "entrySelector"], [/is not a direct sibling/, "notSibling"],
  [/target sibling .* is not active/, "inactiveSibling"], [/guarded movement selection/, "guardedInvocation"], [/InvokingTransition with Effect/, "invocationEffect"],
  [/exit continuation with a Command/, "commandContinuation"], [/without a Command/, "commandless"], [/no applicable TransitionMaterialization/, "noMaterialization"],
  [/StateCollection .* execution/, "stateCollection"], [/would cancel it/, "cancelsInvocation"], [/already has occurrence/, "occupiedDestination"],
  [/leaving suspended source/, "writesSuspendedSource"]
];

/** The category, occurrences and edges a kernel reason names. */
export function kernelSupport(model: UjgModel, reason: string) {
  const tokens = reason.split(/[\s(),;]+/).map((token) => token.replace(/:$/, ""));
  return {
    category: kernelCategories.find(([pattern]) => pattern.test(reason))?.[1] ?? `unrecognized: ${reason}`,
    occurrences: [...new Set(tokens.filter((token) => /^o\d+$/.test(token)))].sort(),
    edges: [...new Set(tokens.filter((token) => model.transitions.has(token) || model.entryTransitions.has(token)))].sort()
  };
}

const sorted = (values: Iterable<string>) => [...values].sort();
const canonical = (configuration: Configuration) =>
  ({ journeys: [...configuration.journeys.entries()].sort(), composites: [...configuration.composites.entries()].sort(), next: configuration.next });

/** Journeys the PoC writes beyond the kernel because it derives cancellation from the source side, which the kernel's footprint omits. */
function sourceCancelled(configuration: Configuration, result: Outcome): ReadonlySet<OccurrenceId> {
  const invocations = result.derivation.delta.cancel.filter(([, step]) => step === "sourceDeparted").map(([invocation]) => invocation);
  return new Set(invocations.flatMap((id) => subtree(configuration, configuration.journeys.get(id)!)));
}

export type Comparison = Readonly<{
  key: string; kind: MoveDenial["kind"] | "permitted"; mismatches: readonly string[]; characterized: boolean; outcome: Outcome;
}>;

function denialMismatch(kernelDenial: MoveDenial | undefined, result: Outcome): string | undefined {
  const mine = result.denial;
  if (kernelDenial?.kind !== mine?.kind) return `denial ${kernelDenial?.kind ?? "none"} vs ${mine?.kind ?? "none"}`;
  if (kernelDenial?.kind === "constraint" && mine?.kind === "constraint" && kernelDenial.scope !== mine.scope) return `constraint scope ${kernelDenial.scope} vs ${mine.scope}`;
  if (kernelDenial?.kind === "required" && mine?.kind === "required" && selectionKey(kernelDenial.candidate) !== selectionKey(mine.candidate)) return "required candidate differs";
  return undefined;
}

function supportMismatch(model: UjgModel, candidate: Candidate, result: Outcome): string | undefined {
  const expected = candidate.supported ? undefined : kernelSupport(model, candidate.reason ?? "");
  const actual = result.support && { category: result.support.category, occurrences: result.support.occurrences, edges: result.support.edges };
  return isDeepStrictEqual(expected, actual) ? undefined : `support ${JSON.stringify(expected)} vs ${JSON.stringify(actual)}`;
}

function footprintMismatch(view: KernelView, configuration: Configuration, result: Outcome, candidate: Candidate): { mismatch?: string; characterized: boolean } {
  const reads = isDeepStrictEqual(sorted(view.footprint.reads), sorted(result.footprint.reads));
  const extra = sorted(result.footprint.writes).filter((id) => !view.footprint.writes.has(id));
  const missing = sorted(view.footprint.writes).filter((id) => !result.footprint.writes.has(id));
  if (reads && !extra.length && !missing.length) return { characterized: false };
  const explained = sourceCancelled(configuration, result);
  const characterized = reads && !missing.length && !candidate.supported && extra.every((id) => explained.has(id));
  return characterized ? { characterized } : { mismatch: `footprint reads ${sorted(view.footprint.reads)} vs ${sorted(result.footprint.reads)}, writes missing ${missing} extra ${extra}`, characterized };
}

function applicationMismatches(model: UjgModel, kernel: SemanticKernel, view: KernelView, before: Configuration, candidate: Candidate, result: Outcome): string[] {
  if (view.denial) return [];
  if (view.error !== undefined || !view.after) return result.after ? [`kernel rejects after application (${view.error}) but the PoC materializes`] : [];
  if (!result.after) return [`kernel applies but the PoC rejects: ${JSON.stringify([result.problems, result.derivation.verdicts.violation])}`];
  const expected = resolveMove(model, candidate, before, view.after);
  const evidence = result.evidence!;
  const checks: ReadonlyArray<readonly [string, unknown, unknown]> = [
    ["after-configuration", canonical(view.after), canonical(result.after)],
    ["removed", sorted(expected.removed), sorted(evidence.removed)],
    ["entered", sorted(expected.entered), sorted(evidence.entered)],
    ["retained", sorted(expected.retained), sorted(evidence.retained)],
    ["invocationReturn", expected.invocationReturn, evidence.invocationReturn],
    ["checkpoint", checkpoint(view.after, 1, kernel.observableLeaves(view.after), before), checkpoint(result.after, 1, observableLeaves(result.after), before)]
  ];
  return checks.filter(([, left, right]) => !isDeepStrictEqual(left, right)).map(([name, left, right]) => `${name}: ${JSON.stringify(left)} vs ${JSON.stringify(right)}`);
}

/** Every comparison for one visited configuration, including pairwise conflict verdicts and determinism. */
export function compareVisit(front: FrontEnd, corpus: FixtureCorpus, visit: Visit): Comparison[] {
  const { model, kernel } = corpus;
  const { configuration, offered } = visit;
  const results = offered.map((candidate) => {
    const view = visit.kernel.get(candidateKey(candidate))!;
    const result = outcome(front, model, configuration, candidate, offered);
    const again = outcome(front, model, configuration, candidate, offered);
    const footprint = footprintMismatch(view, configuration, result, candidate);
    const mismatches = [
      denialMismatch(view.denial, result), supportMismatch(model, candidate, result), footprint.mismatch,
      ...(result.problems.length ? [`validation: ${JSON.stringify(result.problems)}`] : []),
      ...applicationMismatches(model, kernel, view, configuration, candidate, result),
      ...(isDeepStrictEqual(result, again) ? [] : ["nondeterministic derivation"])
    ].filter((item): item is string => item !== undefined);
    return { candidate, view, result, characterized: footprint.characterized, mismatches };
  });
  return results.map((item, index) => {
    const conflictMismatches = results.flatMap((other, position) => {
      if (position <= index) return [];
      const same = conflicts(item.view.footprint, other.view.footprint) === conflicts(item.result.footprint, other.result.footprint);
      return same || item.characterized || other.characterized ? [] : [`conflict verdict with ${other.candidate.edge} differs`];
    });
    return {
      key: `${corpus.fixture} #${visit.index} ${candidateKey(item.candidate).replaceAll("\u0000", " ")}`,
      kind: item.view.denial?.kind ?? "permitted", mismatches: [...item.mismatches, ...conflictMismatches], characterized: item.characterized, outcome: item.result
    };
  });
}

function* comparisons(front: FrontEnd, corpus: readonly FixtureCorpus[]): Generator<Comparison> {
  for (const fixture of corpus) for (const visit of fixture.visits) yield* compareVisit(front, fixture, visit);
}

/** The first `limit` mismatches of a front-end, stopping as soon as they are found. */
export function mismatchesOf(front: FrontEnd, corpus: readonly FixtureCorpus[], limit: number): string[] {
  const found: string[] = [];
  for (const item of comparisons(front, corpus)) {
    found.push(...item.mismatches.map((mismatch) => `${item.key}: ${mismatch}`));
    if (found.length >= limit) break;
  }
  return found.slice(0, limit);
}

export type Summary = Readonly<{
  fixtures: number; openings: number; skipped: readonly string[]; configurations: number; candidates: number;
  byKind: Readonly<Record<string, number>>; byCategory: Readonly<Record<string, number>>; characterized: number;
  conflictPairs: number; mismatches: readonly string[]; iterations: number; facts: number;
}>;

/** Parity of a front-end over the whole corpus. */
export function parity(front: FrontEnd, corpus: readonly FixtureCorpus[]): Summary {
  const all = [...comparisons(front, corpus)];
  const count = (keys: readonly string[]) => keys.reduce<Record<string, number>>((total, key) => ({ ...total, [key]: (total[key] ?? 0) + 1 }), {});
  const visits = corpus.flatMap((fixture) => fixture.visits);
  return {
    fixtures: corpus.length,
    openings: corpus.reduce((sum, fixture) => sum + fixture.openings, 0),
    skipped: corpus.flatMap((fixture) => fixture.skipped.map((item) => `${fixture.fixture}: ${item}`)),
    configurations: visits.length,
    candidates: all.length,
    byKind: count(all.map((item) => item.kind)),
    byCategory: count(all.flatMap((item) => (item.outcome.support ? [item.outcome.support.category] : []))),
    characterized: all.filter((item) => item.characterized).length,
    conflictPairs: visits.reduce((sum, visit) => sum + (visit.offered.length * (visit.offered.length - 1)) / 2, 0),
    mismatches: all.flatMap((item) => item.mismatches.map((mismatch) => `${item.key}: ${mismatch}`)),
    iterations: all.reduce((sum, item) => sum + item.outcome.derivation.iterations, 0),
    facts: all.reduce((sum, item) => sum + item.outcome.derivation.facts, 0)
  };
}

/** Delta and verdict facts as one sorted set, independent of derivation order. */
export const factSet = (facts: Readonly<Record<string, readonly (readonly string[])[]>>) =>
  Object.entries(facts).flatMap(([kind, tuples]) => tuples.map((tuple) => `${kind}(${tuple.join(", ")})`)).sort();

/** Candidates on which two front-ends derive different delta or verdict facts, compared as sets. */
export function disagreements(left: FrontEnd, right: FrontEnd, corpus: readonly FixtureCorpus[]): string[] {
  return corpus.flatMap(({ fixture, model, visits }) => visits.flatMap((visit) => visit.offered.flatMap((candidate) => {
    const [mine, theirs] = [left, right].map((front) => front.derive(model, visit.configuration, selectionOf(candidate)));
    const same = isDeepStrictEqual(factSet(mine.delta), factSet(theirs.delta)) && isDeepStrictEqual(factSet(mine.verdicts), factSet(theirs.verdicts));
    return same ? [] : [`${fixture} #${visit.index} ${candidateKey(candidate).replaceAll("\u0000", " ")}`];
  })));
}
