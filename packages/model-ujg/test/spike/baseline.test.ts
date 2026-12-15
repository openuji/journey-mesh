// Step 1 — Baseline characterization of the unchanged Scenario resolver (`occurrenceOnce` +
// `roundRobin`), `frontierOf`, `replay`, and staged whole-path re-resolution at commit `36a2632`.
// All metric checks validate harness sanity only (non-negative finite integers); no hypothesis
// direction is asserted.
import assert from "node:assert/strict";
import test from "node:test";

import { UjgCompileError } from "../../src/errors.js";
import { scenarioAuthority, stepRequirements } from "../../src/planner/authority.js";
import { conditionContextFor } from "../../src/planner/conditions.js";
import { frontierOf } from "../../src/planner/frontier.js";
import { noContinuation, type Resolved } from "../../src/planner/history.js";
import { replay } from "../../src/planner/replay.js";
import { scenarioMemberOptions } from "../../src/planner/resolvers/scenario/members.js";
import { scenarioResolver, walk } from "../../src/planner/resolvers/scenario/resolve.js";
import type { RepresentationInput } from "../../src/representation.js";
import { loadUjgDocumentGraph } from "../../src/imports.js";
import { buildUjgModel } from "../../src/versions/ed/build.js";
import {
  activeSummary, buildRenameFilesExtended, concreteFiles, conditionalModel, fileRepresentation, invocationModel, journeyIn,
  memberOptions, openPage, progressionModel, publishOrDeleteModel, renameMembers, renameModel,
  scheduleModel, siblingUnidentifiedArrivalModel, tester, withFiles, withMenu, withSelection
} from "./fixtures.js";
import { formatDatum, instrumentKernel, instrumentPolicies, printMetricsEnabled } from "./measure.js";

const assertUnsupported = (fn: () => unknown, pattern: RegExp) =>
  assert.throws(fn, (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && pattern.test(error.message));

const assertSane = (value: number, label: string) =>
  assert.ok(Number.isInteger(value) && value >= 0, `${label} must be a non-negative integer, got ${value}`);

type BaselineRow = Readonly<{
  caseId: string;
  outcome: string;
  moves: readonly string[];
  optional: number;
  unrelated: number;
  distinctConfigs: number;
  candEvals: string;
  lifecycleCalcs: string;
  eagerApplies: string;
  schedNonEmpty: number;
  conflictChecks: string;
  replayTakes: number;
  replayDistinctConfigs: number;
  replayCandEvals: string;
  wholePathRuns: number;
}>;

const rows: BaselineRow[] = [];

function runScheduleBaseline(
  caseId: string,
  entries: Readonly<Record<string, string>>,
  intended: ReadonlySet<string>,
  subjectJourney?: string
) {
  const k = instrumentKernel(scheduleModel);
  const p = instrumentPolicies();
  const opened = k.kernel.open({ entry: "urn:e:site", ...(Object.keys(entries).length ? { select: entries } : {}) });
  const subject = subjectJourney ? journeyIn(opened, subjectJourney).id : journeyIn(opened, "urn:j:site").id;
  try {
    const walked = walk(scheduleModel, opened, subject, p.policies, undefined, k.view);
    const edges = walked.moves.map((m) => m.candidate.edge);
    const ks = k.snapshot();
    const ps = p.snapshot();
    assertSane(ks.distinctConfigurationsEvaluated.value, `${caseId}.distinctConfigs`);
    assertSane(ps.schedulingCalls.value, `${caseId}.schedulingCalls`);
    rows.push({
      caseId, outcome: walked.endpoint, moves: edges,
      optional: walked.moves.filter((m) => !m.required).length,
      unrelated: edges.filter((e) => !intended.has(e)).length,
      distinctConfigs: ks.distinctConfigurationsEvaluated.value,
      candEvals: formatDatum(ks.candidateEvaluations),
      lifecycleCalcs: formatDatum(ks.lifecycleCalculations),
      eagerApplies: formatDatum(ks.eagerArrivalApplies),
      schedNonEmpty: ps.schedulingNonEmptyCalls.value,
      conflictChecks: formatDatum(ps.conflictChecks),
      replayTakes: 0, replayDistinctConfigs: 0, replayCandEvals: "0*", wholePathRuns: 1
    });
    return { walked, kernel: ks, policies: ps };
  } catch (error) {
    const ks = k.snapshot();
    const ps = p.snapshot();
    rows.push({
      caseId, outcome: `error: ${(error as Error).message.split(";")[0]}`, moves: [],
      optional: 0, unrelated: 0,
      distinctConfigs: ks.distinctConfigurationsEvaluated.value,
      candEvals: formatDatum(ks.candidateEvaluations),
      lifecycleCalcs: formatDatum(ks.lifecycleCalculations),
      eagerApplies: formatDatum(ks.eagerArrivalApplies),
      schedNonEmpty: ps.schedulingNonEmptyCalls.value,
      conflictChecks: formatDatum(ps.conflictChecks),
      replayTakes: 0, replayDistinctConfigs: 0, replayCandEvals: "0*", wholePathRuns: 1
    });
    throw error;
  }
}

test("baseline Case A: walking the page interleaves A and B round-robin; scoping to A isolates A", () => {
  const whole = runScheduleBaseline("A (page, want A)", {}, new Set(["urn:t:a1", "urn:t:a2"]));
  assert.deepEqual(whole.walked.moves.map((m) => m.candidate.edge), ["urn:t:a1", "urn:t:b1", "urn:t:a2"]);
  assert.equal(whole.walked.endpoint, "quiescent");
  assert.deepEqual(activeSummary(whole.walked.configuration), ["urn:j:a@urn:s:a2", "urn:j:b@urn:s:b1", "urn:j:c@urn:s:c0", "urn:j:site@urn:s:page"]);

  const scopedA = runScheduleBaseline("A (subject=j:a)", {}, new Set(["urn:t:a1", "urn:t:a2"]), "urn:j:a");
  assert.deepEqual(scopedA.walked.moves.map((m) => m.candidate.edge), ["urn:t:a1", "urn:t:a2"]);
  assert.equal(journeyIn(scopedA.walked.configuration, "urn:j:b").vertex, "urn:s:b0");
});

test("baseline Case B: leaving the page competes with sibling B under round-robin, failing as unresolved schedule", () => {
  assertUnsupported(() => runScheduleBaseline("B (a-leave)", { "urn:j:a": "urn:e:a-leave" }, new Set(["urn:t:a-leave", "urn:t:after-a"])), /Unresolved schedule/);
  assertUnsupported(() => runScheduleBaseline("B (a-pre)", { "urn:j:a": "urn:e:a-pre" }, new Set(["urn:t:a-pre", "urn:t:a-leave", "urn:t:after-a"])), /Unresolved schedule/);
});

test("baseline Case C: CompositionTransition conflicts with B's move; already-current target in progression runs once", () => {
  assertUnsupported(() => runScheduleBaseline("C (a-nav)", { "urn:j:a": "urn:e:a-nav" }, new Set(["urn:ct:to-b2"])), /Unresolved schedule/);

  const k = instrumentKernel(progressionModel);
  const p = instrumentPolicies();
  const { configuration, site } = openPage(progressionModel, { "urn:j:left": "urn:e:left-current" });
  const walked = walk(progressionModel, configuration, site, p.policies, undefined, k.view);
  assert.deepEqual(walked.moves.map((m) => m.candidate.edge), ["urn:ct:show-list"]);
  assert.equal(walked.endpoint, "quiescent");
  assert.equal(walked.omitted.length, 1);
});

test("baseline Case D: walk has no observation-only mode on active moves; replay refuses ending during active invocation", () => {
  const { walked } = runScheduleBaseline("D (page observe)", {}, new Set());
  assert.equal(walked.moves.length, 3);
  assert.equal(walked.endpoint, "quiescent");

  // Starting an invocation and stopping without exiting it: replay's `assertNothingPending` refuses completion.
  const k = instrumentKernel(invocationModel);
  const opened = k.kernel.open({ entry: "urn:e:site" });
  const share = k.kernel.permittedMoves(opened).find((c) => c.edge === "urn:inv:share")!;
  const afterShare = k.kernel.apply(opened, share);
  assert.equal(k.kernel.completionBlocker(afterShare)?.kind, "constraint");
  assertUnsupported(() => replay(invocationModel, { name: "probe" }, [{
    name: "open-dialog",
    steps: [
      { open: { entry: "urn:e:site", session: tester } },
      { move: { rule: share.rule, edge: share.edge, source: share.source, from: share.from, toEntry: share.toEntry }, session: tester }
    ]
  }], k.kernel), /ends while invocation urn:inv:share .* is active/);
});

test("baseline Case E & G: rename-files resolves 6 moves; adding unrelated affordances or publish/delete fails", async () => {
  const full = withSelection(withMenu(withFiles()));
  const kResolve = instrumentKernel(renameModel, full);
  const kReplay = instrumentKernel(renameModel, full);
  const authority = scenarioAuthority(renameModel, undefined, undefined, scenarioMemberOptions(renameModel, { members: renameMembers }));
  const resolver = scenarioResolver({}, authority);
  const proposals = resolver.resolve({ model: renameModel, kernel: kResolve.view });
  const replayed = replay(renameModel, resolver, proposals, kReplay.kernel, authority);
  const expected = ["urn:t:select", "urn:t:open-options", "urn:t:option-border", "urn:t:option-border", "urn:t:rename", "urn:t:submit"];
  assert.deepEqual(replayed.moves.map((m) => m.edge), expected);
  assert.deepEqual(replayed.evidence.endpoints, ["urn:step:rename: quiescent"]);

  // Measure scheduling calls directly via `walk()` on the identical opened configuration and confirm parity.
  const kWalk = instrumentKernel(renameModel, full);
  const pWalk = instrumentPolicies();
  const opened = kWalk.kernel.open({ entry: "urn:e:app" });
  const step = authority.steps[0]!;
  const walked = walk(renameModel, opened, journeyIn(opened, "urn:j:app").vertexOccurrence, pWalk.policies, undefined, kWalk.view, conditionContextFor(step), stepRequirements(renameModel, step, authority.members));
  assert.deepEqual(walked.moves.map((m) => m.candidate.edge), expected);

  rows.push({
    caseId: "E (rename, full)", outcome: walked.endpoint, moves: expected,
    optional: 6, unrelated: 0,
    distinctConfigs: kResolve.snapshot().distinctConfigurationsEvaluated.value,
    candEvals: formatDatum(kResolve.snapshot().candidateEvaluations),
    lifecycleCalcs: formatDatum(kResolve.snapshot().lifecycleCalculations),
    eagerApplies: formatDatum(kResolve.snapshot().eagerArrivalApplies),
    schedNonEmpty: pWalk.snapshot().schedulingNonEmptyCalls.value,
    conflictChecks: formatDatum(pWalk.snapshot().conflictChecks),
    replayTakes: kReplay.snapshot().takeCalls.value,
    replayDistinctConfigs: kReplay.snapshot().distinctConfigurationsEvaluated.value,
    replayCandEvals: formatDatum(kReplay.snapshot().candidateEvaluations),
    wholePathRuns: 1
  });

  // Extended rename-files: unrelated sibling `urn:j:search` gets interleaved and then `urn:t:download` fails as unresolved branch.
  const extended = await buildRenameFilesExtended();
  const extAuth = scenarioAuthority(extended, undefined, undefined, scenarioMemberOptions(extended, { members: renameMembers }));
  const extKernel = instrumentKernel(extended, full);
  assertUnsupported(() => scenarioResolver({}, extAuth).resolve({ model: extended, kernel: extKernel.view }), /Unresolved branch at urn:j:file .* urn:t:download, urn:t:open-options/);

  // Case G: publish vs delete under identical Scenario/Step/Conditions fails as unresolved branch.
  const pd = await publishOrDeleteModel();
  const pdAuth = scenarioAuthority(pd);
  assertUnsupported(() => scenarioResolver({}, pdAuth).resolve({ model: pd, kernel: instrumentKernel(pd).view }), /Unresolved branch at urn:j:doc/);

  // Shared-kernel check (mirroring `compile.ts:118-122`): because `replay()` opens a fresh Configuration,
  // `createKernel`'s WeakMap gets no cache reuse between resolution and replay.
  const kShared = instrumentKernel(renameModel, full);
  const sharedProposals = resolver.resolve({ model: renameModel, kernel: kShared.view });
  const afterResolve = kShared.snapshot().distinctConfigurationsEvaluated.value;
  replay(renameModel, resolver, sharedProposals, kShared.kernel, authority);
  const afterReplay = kShared.snapshot().distinctConfigurationsEvaluated.value;
  assert.equal(afterReplay, afterResolve + kReplay.snapshot().distinctConfigurationsEvaluated.value);
});

test("baseline Case H: 2-Step conditional Scenario resolves 6 moves under step-path assumptions", () => {
  const base = "https://example.com/ujg/scenario/reuse";
  const iri = (frag: string) => `${base}${frag}`;
  const assumptions = {
    steps: [
      { stepPath: [iri("#shipping-address"), iri("#enter-address")], conditions: { [iri("#express")]: true } },
      { stepPath: [iri("#billing-address"), iri("#enter-address")], conditions: { [iri("#standard")]: true } }
    ]
  };
  const authority = scenarioAuthority(conditionalModel, iri("#checkout"), assumptions);
  const kRes = instrumentKernel(conditionalModel);
  const kRep = instrumentKernel(conditionalModel);
  const resolver = scenarioResolver({}, authority);
  const proposals = resolver.resolve({ model: conditionalModel, kernel: kRes.view });
  const replayed = replay(conditionalModel, resolver, proposals, kRep.kernel, authority);
  const expected = [
    iri("#choose-express"), iri("#save-express-shipping"), iri("#to-billing"),
    iri("#choose-standard"), iri("#save-standard-billing"), iri("#to-review")
  ];
  assert.deepEqual(replayed.moves.map((m) => m.edge), expected);
  // Also walk Step 0 and Step 1 via `walk()` with instrumented policies to measure exact scheduling calls.
  const kWalkH = instrumentKernel(conditionalModel);
  const pWalkH = instrumentPolicies();
  let hCfg = kWalkH.kernel.open({ entry: iri("#account-entry") });
  for (const step of authority.steps) {
    const sub = [...hCfg.composites.values()].find((c) => c.composite === step.subject)!.id;
    hCfg = walk(conditionalModel, hCfg, sub, pWalkH.policies, undefined, kWalkH.view, conditionContextFor(step, authority.assumptions)).configuration;
  }
  rows.push({
    caseId: "H (checkout 2-step)", outcome: replayed.evidence.endpoints!.toString(), moves: expected,
    optional: 4, unrelated: 0,
    distinctConfigs: kRes.snapshot().distinctConfigurationsEvaluated.value,
    candEvals: formatDatum(kRes.snapshot().candidateEvaluations),
    lifecycleCalcs: formatDatum(kRes.snapshot().lifecycleCalculations),
    eagerApplies: formatDatum(kRes.snapshot().eagerArrivalApplies),
    schedNonEmpty: pWalkH.snapshot().schedulingNonEmptyCalls.value,
    conflictChecks: formatDatum(pWalkH.snapshot().conflictChecks),
    replayTakes: kRep.snapshot().takeCalls.value,
    replayDistinctConfigs: kRep.snapshot().distinctConfigurationsEvaluated.value,
    replayCandEvals: formatDatum(kRep.snapshot().candidateEvaluations),
    wholePathRuns: 1
  });
});

test("baseline Case F: loops fail as Cycle under occurrence-once + round-robin", () => {
  assertUnsupported(() => runScheduleBaseline("F (a-loop)", { "urn:j:a": "urn:e:a-loop" }, new Set(["urn:t:loop-there", "urn:t:loop-back"])), /Cycle: urn:t:loop-back/);
  assertUnsupported(() => runScheduleBaseline("F (a-self)", { "urn:j:a": "urn:e:a-self" }, new Set(["urn:t:a-self"])), /Cycle: urn:t:a-self/);
});

test("baseline Case I preview: rename-files runs 4 whole-path resolutions (12 replayed moves); global arrivalOf sees unrelated sibling", async () => {
  const stages: readonly RepresentationInput[] = [{}, withFiles(), withMenu(withFiles()), withSelection(withMenu(withFiles()))];
  const authority = scenarioAuthority(renameModel, undefined, undefined, scenarioMemberOptions(renameModel, { members: renameMembers }));
  const resolver = scenarioResolver({}, authority);
  let totalReplayTakes = 0;
  let totalReplayDistinct = 0;
  let totalReplayCand = 0;
  let totalDistinctConfigs = 0;
  let totalCandEvals = 0;
  let totalLifecycle = 0;
  let totalEagerApplies = 0;
  let totalSchedNonEmpty = 0;
  let totalConflicts = 0;
  const frontiers: Array<string | undefined> = [];
  let previous: Resolved | undefined;
  const step = authority.steps[0]!;

  for (const stage of stages) {
    const kRes = instrumentKernel(renameModel, stage);
    const kRep = instrumentKernel(renameModel, stage);
    const proposals = resolver.resolve({ model: renameModel, kernel: kRes.view });
    const result = replay(renameModel, resolver, proposals, kRep.kernel, authority);
    const now: Resolved = { history: result.history, ...(result.frontier ? { frontier: result.frontier } : {}) };
    if (previous) assert.equal(noContinuation(previous, now), undefined);
    previous = now;
    frontiers.push(result.frontier?.kind);
    const rs = kRes.snapshot();
    const rps = kRep.snapshot();
    totalDistinctConfigs += rs.distinctConfigurationsEvaluated.value;
    totalCandEvals += rs.candidateEvaluations.value;
    totalLifecycle += rs.lifecycleCalculations.value;
    totalEagerApplies += rs.eagerArrivalApplies.value;
    totalReplayTakes += rps.takeCalls.value;
    totalReplayDistinct += rps.distinctConfigurationsEvaluated.value;
    totalReplayCand += rps.candidateEvaluations.value;

    const kWalk = instrumentKernel(renameModel, stage);
    const pWalk = instrumentPolicies();
    const opened = kWalk.kernel.open({ entry: "urn:e:app" });
    const walked = walk(renameModel, opened, journeyIn(opened, "urn:j:app").vertexOccurrence, pWalk.policies, undefined, kWalk.view, conditionContextFor(step), stepRequirements(renameModel, step, authority.members));
    assert.deepEqual(walked.moves.map((m) => m.candidate.edge), result.moves.map((m) => m.edge));
    totalSchedNonEmpty += pWalk.snapshot().schedulingNonEmptyCalls.value;
    totalConflicts += pWalk.snapshot().conflictChecks.value;
  }

  assert.deepEqual(frontiers, ["entering", "arrival", "selection", undefined]);
  assert.equal(totalReplayTakes, 12); // 0 + 2 + 4 + 6
  assertSane(totalEagerApplies, "rename-staged.eagerApplies");
  rows.push({
    caseId: "I (rename, 4 stages)", outcome: "entering->arrival->selection->quiescent",
    moves: ["0", "2", "4", "6"],
    optional: 6, unrelated: 0,
    distinctConfigs: totalDistinctConfigs,
    candEvals: `${totalCandEvals}*`,
    lifecycleCalcs: `${totalLifecycle}*`,
    eagerApplies: `≤${totalEagerApplies}`,
    schedNonEmpty: totalSchedNonEmpty,
    conflictChecks: `${totalConflicts}*`,
    replayTakes: totalReplayTakes,
    replayDistinctConfigs: totalReplayDistinct,
    replayCandEvals: `${totalReplayCand}*`,
    wholePathRuns: 4
  });

  // `concrete-files` objective frontier when structure is supplied without recognition.
  const filesModel = buildUjgModel(await loadUjgDocumentGraph(concreteFiles));
  const filesAuth = scenarioAuthority(filesModel, undefined, undefined, scenarioMemberOptions(filesModel, memberOptions));
  const [proposal] = scenarioResolver({}, filesAuth).resolve({ model: filesModel, kernel: instrumentKernel(filesModel, { structure: fileRepresentation().structure }).view });
  assert.equal(proposal!.frontier?.kind, "objective");

  // Global `arrivalOf` surfaces an unrelated sibling's unidentified arrival even when walking subject = `urn:j:a`.
  const sibModel = await siblingUnidentifiedArrivalModel();
  const sibKernel = instrumentKernel(sibModel);
  const opened = sibKernel.kernel.open({ entry: "urn:e:app" });
  const missing = frontierOf(sibModel, sibKernel.view, opened, []);
  assert.equal(missing?.kind, "arrival");
  assert.equal(missing.collection, "urn:collection:items");
  const walkedA = walk(sibModel, opened, journeyIn(opened, "urn:j:a").id, instrumentPolicies().policies, undefined, sibKernel.view);
  assert.equal(walkedA.endpoint, "frontier");
  assert.equal(walkedA.moves.length, 0);
});

test.after(() => {
  if (!printMetricsEnabled()) return;
  console.log("\n=== BASELINE METRICS (resolve kernel; * = inferred, <= = upper bound) ===");
  for (const row of rows) console.log(JSON.stringify(row));
});
