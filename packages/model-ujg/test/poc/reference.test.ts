// A temporary migration artifact for Stages 9R and 9a, not a permanent regression suite: delete test/poc when Stage 9a
// is accepted (stage9a.yamlld is that stage's starting material). It is type-checked with the other tests but is outside
// `pnpm test`; run it from packages/model-ujg with `node --import tsx --test test/poc/reference.test.ts`. Never recapture
// baseline/: no current source can produce it.
//
// The current binding against those frozen baseline answers. Stages 9R and 9a preserve them but for the changes named
// below; any other difference fails. The last test shows the comparison does report a changed answer.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { isDeepStrictEqual } from "node:util";

import type { UjgModel } from "../../src/model/model.js";
import type { Candidate } from "../../src/semantics/candidates.js";
import { conflicts, withExitContinuations, type Footprint } from "../../src/semantics/footprint.js";
import { createKernel, defaultRules, type SemanticKernel } from "../../src/semantics/kernel.js";
import { calculate } from "../../src/semantics/lifecycle.js";
import { checkpoint } from "../../src/semantics/walk.js";
import {
  baseline, configurationAnswer, digest, modelOf, openAnswer, planAnswer, records, restore, searchAnswer, unordered,
  type FootprintParts, type KernelRecord, type PlanRecord, type SearchRecord, type Stored
} from "./reference/answers.js";

/** The current parts: the shared calculation of an executable rule's movement, or a discovery rule's own footprint. */
const parts: FootprintParts = (model, configuration, candidate) => {
  const rule = defaultRules.find((item) => item.rule === candidate.rule)!;
  if (rule.executable) {
    const lifecycle = calculate({ model, before: configuration, candidate }, rule.movement(model, configuration, candidate));
    return { direct: lifecycle, scheduled: lifecycle.scheduled };
  }
  return {
    direct: rule.footprint(model, configuration, candidate),
    scheduled: withExitContinuations(model, configuration, candidate, { reads: new Set(), writes: new Set() }).writes
  };
};

type Fields = Readonly<Record<string, unknown>>;
type CandidateAnswer = Fields & Readonly<{ candidate: Candidate }>;
type Answer = Fields & Readonly<{ offered: Readonly<{ value?: readonly CandidateAnswer[] }> }>;
/** One answered field that differs, with the candidate it belongs to when it belongs to one. */
type Difference = Readonly<{ document: string; where: string; field: string; candidate?: Candidate; actual: unknown; expected: unknown }>;

const named = ({ rule, edge, source, direction, child }: Candidate) => [rule, edge, "at", source, direction, child && `from ${child}`].filter(Boolean).join(" ");

type Where = Readonly<{ document: string; where: string }>;

const fields = ({ document, where }: Where, actual: Fields, expected: Fields, candidate?: Candidate): Difference[] =>
  Object.keys(expected).filter((field) => !isDeepStrictEqual(actual[field], expected[field])).map((field) => ({
    document, where: candidate ? `${where} ${named(candidate)}` : where, field, ...(candidate ? { candidate } : {}), actual: actual[field], expected: expected[field]
  }));

/** Where two configuration answers differ: candidate by candidate where both list the same number of them. */
function answerDifferences(where: Where, actual: Answer, expected: Answer): Difference[] {
  const left = actual.offered.value;
  const right = expected.offered.value;
  if (!left || !right || left.length !== right.length) return fields(where, actual, expected);
  const { offered: _actual, ...rest } = actual;
  const { offered: _expected, ...wanted } = expected;
  return [...fields(where, rest, wanted), ...right.flatMap((item, index) => fields(where, left[index], item, item.candidate))];
}

/** Where the kernel `create` builds answers differently from the baseline. */
async function kernelDifferences(create: (model: UjgModel) => SemanticKernel): Promise<Difference[]> {
  const differences: Difference[] = [];
  for (const { document, openings, configurations } of await records<KernelRecord>("kernel.json.gz")) {
    const model = await modelOf(document);
    const kernel = create(model);
    for (const { entry, answer } of openings) differences.push(...fields({ document, where: `${document} open ${entry}` }, { open: openAnswer(kernel, entry) }, { open: answer }));
    configurations.forEach(({ configuration, answer }, index) => differences.push(...answerDifferences(
      { document, where: `${document} configuration ${index}` }, configurationAnswer(model, kernel, parts, restore(configuration)) as Answer, answer as Answer)));
  }
  return differences;
}

const fixtures = "packages/model-ujg/test";
const invocation = `${fixtures}/fixtures/ed/semantics/invocation.yamlld`;
const stage9a = `${fixtures}/poc/fixtures/stage9a.yamlld`;

/**
 * Change 1 (implementation-plan §12). Graph forbids a movement outside an active invocation only to a retained
 * CompositeState; every other one is legal Graph this binding defers. For these movements alone, by document and edge,
 * the denial becomes `unsupported` and `apply` says so.
 */
const deferredMovements: Readonly<Record<string, readonly string[]>> = {
  [invocation]: ["urn:ct:keep-body", "urn:ct:replace-body", "urn:t:footer-step"],
  [stage9a]: [
    "urn:inv:help", "urn:inv:settings", "urn:out:home", "urn:out:quiet-sign-out", "urn:out:sign-out",
    "urn:t:cancel", "urn:t:privacy", "urn:t:save", "urn:t:security"
  ]
};
const deferral = (description: string) => `this binding defers movement outside ${description} until it completes`;

function isDeferred({ document, field, candidate, actual, expected }: Difference): boolean {
  if (!candidate || !deferredMovements[document]?.includes(candidate.edge)) return false;
  if (field === "denial") {
    const { value } = expected as { value: { kind: string; description: string } };
    return value.kind === "constraint" && isDeepStrictEqual(actual, { value: { kind: "unsupported", reason: deferral(value.description) } });
  }
  const description = /is not permitted while (.*) is active$/.exec((expected as { error?: string }).error ?? "")?.[1];
  return field === "move" && description !== undefined
    && isDeepStrictEqual(actual, { error: `Candidate ${candidate.edge} is not supported: ${deferral(description)}` });
}

/**
 * Change 2 (approved 2026-12-09). In the hand-built nested configuration, Help's Sign out cancels both invocations
 * (spec 365): the shared departure also writes Settings o3, which the baseline footprint left out.
 */
function isNestedDeparture({ document, field, candidate, actual, expected }: Difference): boolean {
  if (document !== stage9a || candidate?.edge !== "urn:out:sign-out" || candidate.source !== "o5") return false;
  const { value } = expected as { value: { reads: string[]; writes: string[] } };
  return (field === "footprint" || field === "direct") && isDeepStrictEqual(actual, { value: { reads: value.reads, writes: [...value.writes, "o3"].sort() } });
}

/**
 * Change 3 (Stage 9a). What the baseline refused only because it cancels an invocation is now performed, or refused for
 * what else stands against it. Footprints are unchanged; cancellation.test.ts states the resulting configurations.
 */
const isCancellation = ({ field, candidate }: Difference): boolean => ["candidate", "denial", "move"].includes(field)
  && ((candidate as { reason?: string } | undefined)?.reason?.endsWith("would cancel it; invocation cancellation is not supported") ?? false);
/** What now stands against such a movement, if anything. */
const standing = (differences: readonly Difference[]) => differences.filter((item) => item.field === "candidate").reduce<Record<string, number>>((tally, { actual }) => {
  const { reason = "performed" } = actual as { reason?: string };
  const kind = /already has occurrence|nested invocation cancellation|performed/.exec(reason)?.[0] ?? reason;
  return { ...tally, [kind]: (tally[kind] ?? 0) + 1 };
}, {});

const unexpected = (difference: Difference) => !isDeferred(difference) && !isNestedDeparture(difference) && !isCancellation(difference);
const described = (differences: readonly Difference[]) => differences.map(({ where, field }) => `${where}: ${field}`).slice(0, 30);

it("the baseline records are the ones captured", async () => {
  const manifest = JSON.parse(await readFile(new URL("MANIFEST.json", baseline), "utf8")) as { sha256: Record<string, string> };
  for (const [file, sha256] of Object.entries(manifest.sha256)) assert.equal(digest(await readFile(new URL(file, baseline))), sha256, file);
});

it("the kernel answers every recorded opening and configuration as the baseline did, but for the named changes", async () => {
  const differences = await kernelDifferences(createKernel);
  assert.deepEqual(described(differences.filter(unexpected)), []);
  const deferred = differences.filter(isDeferred);
  const changed = deferred.filter(({ field }) => field === "denial");
  assert.deepEqual(
    Object.fromEntries(Object.keys(deferredMovements).map((document) => [document, [...new Set(changed.filter((item) => item.document === document).map((item) => item.candidate!.edge))].sort()])),
    deferredMovements
  );
  assert.deepEqual([changed.length, deferred.length - changed.length], [97, 97]);
  assert.deepEqual(differences.filter(isNestedDeparture).map(({ field }) => field).sort(), ["direct", "footprint"]);
  assert.deepEqual(standing(differences.filter(isCancellation)), { performed: 350, "already has occurrence": 149, "nested invocation cancellation": 1 });
});

it("every constraint denial that remains is at a CompositeState, 19 of the baseline's 116", async () => {
  let remaining = 0;
  for (const { document, configurations } of await records<KernelRecord>("kernel.json.gz")) {
    const kernel = createKernel(await modelOf(document));
    for (const configuration of configurations.map((item) => restore(item.configuration))) {
      for (const candidate of kernel.candidates(configuration)) {
        if (kernel.denialFor(configuration, candidate)?.kind !== "constraint") continue;
        assert.ok(configuration.composites.has(candidate.sourceVertex), `${document} ${named(candidate)}`);
        remaining++;
      }
    }
  }
  assert.equal(remaining, 116 - 97);
});

type RecordedCandidate = Readonly<{
  candidate: Candidate;
  footprint: Readonly<{ value: Readonly<{ reads: readonly string[]; writes: readonly string[] }> }>;
  move: Readonly<{ value?: Readonly<{ after: unknown; retained: readonly string[] }> }>;
}>;
type RecordedAnswer = Readonly<{ offered: Readonly<{ value: readonly RecordedCandidate[] }>; observable: Readonly<{ value: readonly string[] }> }>;

/** Every recorded configuration of every document, with the current kernel of its document. */
async function* recorded() {
  for (const { document, configurations } of await records<KernelRecord>("kernel.json.gz")) {
    const kernel = createKernel(await modelOf(document));
    const all = configurations.map((item) => ({ stored: item.configuration as Stored, answer: item.answer as RecordedAnswer }));
    for (const [index, { stored, answer }] of all.entries()) yield { where: `${document} configuration ${index}`, kernel, before: restore(stored), answer, all };
  }
}

const pairs = <T>(items: readonly T[]): (readonly [T, T])[] => items.flatMap((left, index) => items.slice(index + 1).map((right) => [left, right] as const));
const asSets = ({ reads, writes }: RecordedCandidate["footprint"]["value"]): Footprint => ({ reads: new Set(reads), writes: new Set(writes) });

it("every pair of offered movements conflicts exactly as in the baseline", async () => {
  const differences: string[] = [];
  const seen = { pairs: 0, conflicting: 0 };
  for await (const { where, kernel, before, answer } of recorded()) {
    const prints = answer.offered.value.map(({ candidate, footprint }) => ({ candidate, was: asSets(footprint.value), is: kernel.footprint(before, candidate) }));
    for (const [left, right] of pairs(prints)) {
      const expected = conflicts(left.was, right.was);
      seen.pairs++;
      seen.conflicting += Number(expected);
      if (conflicts(left.is, right.is) !== expected) differences.push(`${where}: ${named(left.candidate)} / ${named(right.candidate)}`);
    }
  }
  assert.deepEqual(differences, []);
  assert.ok(seen.conflicting > 0 && seen.conflicting < seen.pairs, JSON.stringify(seen));
});

it("every recorded movement observes the baseline's leaves with the baseline's continuity", async () => {
  const differences: string[] = [];
  const seen = { moves: 0, compared: 0, retained: 0, entered: 0 };
  for await (const { where, kernel, before, answer, all } of recorded()) {
    for (const { candidate, move } of answer.offered.value) {
      if (!move.value) continue;
      seen.moves++;
      const { after: reached, retained } = move.value;
      // The baseline's leaves of the result are known where the result is itself a recorded configuration.
      const same = all.find((item) => isDeepStrictEqual(unordered(restore(item.stored)), reached));
      if (!same) continue;
      seen.compared++;
      const after = kernel.apply(before, candidate);
      const observed = checkpoint(after, 1, kernel.observableLeaves(after), before).observations.map((item) => `${item.occurrence} ${item.continuity}`).sort();
      const expected = same.answer.observable.value.map((id) => `${id} ${retained.includes(id) ? "retained" : "entered"}`).sort();
      for (const item of expected) seen[item.endsWith("retained") ? "retained" : "entered"]++;
      if (!isDeepStrictEqual(observed, expected)) differences.push(`${where}: ${named(candidate)}`);
    }
  }
  assert.deepEqual(differences, []);
  assert.ok(seen.compared > 0 && seen.retained > 0 && seen.entered > 0, JSON.stringify(seen));
});

it("every recorded Scenario compiles to the baseline plan or diagnostic", async () => {
  const differences: string[] = [];
  for (const { document, journeyId, answer } of await records<PlanRecord>("plans.json.gz")) {
    if (!isDeepStrictEqual(await planAnswer(document, journeyId), answer)) differences.push(`${document} ${journeyId ?? "(no selection)"}`);
  }
  assert.deepEqual(differences, []);
});

it("every recorded structural path search answers as the baseline did", async () => {
  const differences: string[] = [];
  for (const { document, journeyId, answer } of await records<SearchRecord>("search.json.gz")) {
    if (!isDeepStrictEqual(await searchAnswer(document, journeyId), answer)) differences.push(`${document} ${journeyId}`);
  }
  assert.deepEqual(differences, []);
});

it("the comparison reports a kernel whose footprints omit their writes", async () => {
  const forgetful = (model: UjgModel): SemanticKernel => {
    const kernel = createKernel(model);
    return { ...kernel, footprint: (configuration, candidate) => ({ reads: kernel.footprint(configuration, candidate).reads, writes: new Set() }) };
  };
  const [first] = (await kernelDifferences(forgetful)).filter(unexpected);
  assert.equal(first?.field, "footprint");
});
