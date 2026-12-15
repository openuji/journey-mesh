// Step 2 — Minimal intent-driven progression tests covering Cases A–H and J over the unchanged
// `KernelView` and independent `replay()`, plus semantic-resolvability vs. execution-support checks,
// completion-semantics probes, and neutral measurement recording (no positive benchmark assertions).
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { UjgCompileError } from "../../src/errors.js";
import { scenarioAuthority, stepRequirements } from "../../src/planner/authority.js";
import { conditionContextFor } from "../../src/planner/conditions.js";
import { replay } from "../../src/planner/replay.js";
import { scenarioMemberOptions } from "../../src/planner/resolvers/scenario/members.js";
import {
  activeSummary, buildConditionalWithUnrelated, buildRenameFilesCancel, buildRenameFilesExtended,
  conditionalModel, convergingDiamondModel, diamondModel, guardedRequiredExitModel, invocationModel,
  journeyIn, movesModel, progressionModel, publishOrDeleteModel, renameMembers, renameModel,
  reversedScheduleModel, scheduleModel, sharedCommandSameStateModel, sharedCommandSiblingsModel,
  siblingUnidentifiedArrivalModel, tester, unequalForkModel, withFiles, withMenu, withSelection
} from "./fixtures.js";
import { countLoc, formatDatum, instrumentKernel, printMetricsEnabled, type WorkClass } from "./measure.js";
import { findUniquePath, resolve, runFrom, runIntent, runScenarioIntent, type Selection } from "./resolver.js";

const assertUnsupported = (fn: () => unknown, pattern: RegExp) =>
  assert.throws(fn, (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && pattern.test(error.message));

const assertSane = (value: number, label: string) =>
  assert.ok(Number.isInteger(value) && value >= 0, `${label} must be a non-negative integer, got ${value}`);

type ExpRow = Readonly<{
  caseId: string;
  workClass: WorkClass;
  selectionLevel: string;
  callerItems: number;
  callerFields: number;
  outcome: string;
  moves: readonly string[];
  optional: number;
  unrelated: number;
  distinctConfigs: number;
  candEvals: string;
  lifecycleCalcs: string;
  eagerApplies: string;
  schedNonEmpty: number;
  conflictChecks: number;
  replayTakes: number;
  replayDistinctConfigs: number;
  replayCandEvals: string;
  probePopped?: number;
  probeGenerated?: number;
}>;

const rows: ExpRow[] = [];

const countSelectionFields = (selections: readonly Selection[]): number =>
  selections.reduce((sum, item) => sum + (item.kind === "action" ? Object.keys(item.match).length : 0), 0);

function runScheduleIntent(
  caseId: string,
  workClass: WorkClass,
  selectionLevel: string,
  entries: Readonly<Record<string, string>>,
  selections: readonly Selection[],
  intended: ReadonlySet<string>
) {
  const kRes = instrumentKernel(scheduleModel);
  const kRep = instrumentKernel(scheduleModel);
  const open = { entry: "urn:e:site", ...(Object.keys(entries).length ? { select: entries } : {}), session: tester };
  const ran = runIntent(scheduleModel, open, selections, { kernel: kRes.view });
  const edges = ran.moves.map((m) => m.candidate.edge);
  if (ran.outcome.kind === "fulfilled" && !ran.outcome.lifecycleBlocker) {
    const replayed = replay(scheduleModel, { name: "intent" }, [ran.proposal], kRep.kernel);
    assert.deepEqual(replayed.moves.map((m) => m.edge), edges);
  }
  const rs = kRes.snapshot();
  const rps = kRep.snapshot();
  assertSane(rs.distinctConfigurationsEvaluated.value, `${caseId}.distinctConfigs`);
  assertSane(rs.candidateEvaluations.value, `${caseId}.candEvals`);
  rows.push({
    caseId, workClass, selectionLevel,
    callerItems: selections.length,
    callerFields: countSelectionFields(selections),
    outcome: ran.outcome.kind, moves: edges,
    optional: ran.moves.filter((m) => m.role === "intentional").length,
    unrelated: edges.filter((e) => !intended.has(e)).length,
    distinctConfigs: rs.distinctConfigurationsEvaluated.value,
    candEvals: formatDatum(rs.candidateEvaluations),
    lifecycleCalcs: formatDatum(rs.lifecycleCalculations),
    eagerApplies: formatDatum(rs.eagerArrivalApplies),
    schedNonEmpty: 0, conflictChecks: 0,
    replayTakes: rps.takeCalls.value,
    replayDistinctConfigs: rps.distinctConfigurationsEvaluated.value,
    replayCandEvals: formatDatum(rps.candidateEvaluations)
  });
  return ran;
}

test("Case A: co-present Journeys progress only where selected; equivalent-work run matches baseline moves", () => {
  const onlyA = runScheduleIntent("A (want A only)", "less-or-different-work", "intentional-action (Command)", {}, [
    { kind: "action", match: { command: "urn:c:a1" } },
    { kind: "action", match: { command: "urn:c:a2" } }
  ], new Set(["urn:t:a1", "urn:t:a2"]));
  assert.equal(onlyA.outcome.kind, "fulfilled");
  assert.deepEqual(onlyA.moves.map((m) => m.candidate.edge), ["urn:t:a1", "urn:t:a2"]);
  assert.deepEqual(activeSummary(onlyA.configuration), ["urn:j:a@urn:s:a2", "urn:j:b@urn:s:b0", "urn:j:c@urn:s:c0", "urn:j:site@urn:s:page"]);

  const partialA = runScheduleIntent("A (stop after a1)", "less-or-different-work", "intentional-action (Command)", {}, [
    { kind: "action", match: { command: "urn:c:a1" } }
  ], new Set(["urn:t:a1"]));
  assert.equal(partialA.outcome.kind, "fulfilled");
  assert.equal(journeyIn(partialA.configuration, "urn:j:a").vertex, "urn:s:a1");
  assert.equal(journeyIn(partialA.configuration, "urn:j:b").vertex, "urn:s:b0");

  const onlyB = runScheduleIntent("A (want B only)", "less-or-different-work", "intentional-action (Command)", {}, [
    { kind: "action", match: { command: "urn:c:b1" } }
  ], new Set(["urn:t:b1"]));
  assert.equal(onlyB.outcome.kind, "fulfilled");
  assert.deepEqual(onlyB.moves.map((m) => m.candidate.edge), ["urn:t:b1"]);
  assert.equal(journeyIn(onlyB.configuration, "urn:j:a").vertex, "urn:s:a0");

  // Equivalent-work control: exact same 3 moves as baseline `walk()`.
  const equiv = runScheduleIntent("A (equiv a1,b1,a2)", "equivalent-work", "intentional-action (Command)", {}, [
    { kind: "action", match: { command: "urn:c:a1" } },
    { kind: "action", match: { command: "urn:c:b1" } },
    { kind: "action", match: { command: "urn:c:a2" } }
  ], new Set(["urn:t:a1", "urn:t:b1", "urn:t:a2"]));
  assert.equal(equiv.outcome.kind, "fulfilled");
  assert.deepEqual(equiv.moves.map((m) => m.candidate.edge), ["urn:t:a1", "urn:t:b1", "urn:t:a2"]);
});

test("Case B: leaving a composite drains required exit continuations without scheduling conflicts", () => {
  const leave = runScheduleIntent("B (a-leave)", "baseline-blocked", "intentional-action (Command)", { "urn:j:a": "urn:e:a-leave" }, [
    { kind: "action", match: { command: "urn:c:leave" } }
  ], new Set(["urn:t:a-leave", "urn:t:after-a"]));
  assert.equal(leave.outcome.kind, "fulfilled");
  assert.deepEqual(leave.moves.map((m) => [m.candidate.edge, m.role]), [["urn:t:a-leave", "intentional"], ["urn:t:after-a", "required"]]);
  assert.deepEqual(activeSummary(leave.configuration), ["urn:j:site@urn:s:done"]);

  const preLeave = runScheduleIntent("B (a-pre -> leave)", "baseline-blocked", "intentional-action (Command)", { "urn:j:a": "urn:e:a-pre" }, [
    { kind: "action", match: { command: "urn:c:pre" } },
    { kind: "action", match: { command: "urn:c:leave" } }
  ], new Set(["urn:t:a-pre", "urn:t:a-leave", "urn:t:after-a"]));
  assert.equal(preLeave.outcome.kind, "fulfilled");
  assert.deepEqual(preLeave.moves.map((m) => [m.candidate.edge, m.role]), [["urn:t:a-pre", "intentional"], ["urn:t:a-leave", "intentional"], ["urn:t:after-a", "required"]]);

  // Nested continuation chain in `moves.yamlld` (`body-wizard`).
  const k = instrumentKernel(movesModel);
  const wiz = runIntent(movesModel, { entry: "urn:e:site", select: { "urn:j:body": "urn:e:body-wizard" }, session: tester }, [
    { kind: "action", match: { command: "urn:c:step" } }
  ], { kernel: k.view });
  assert.equal(wiz.outcome.kind, "fulfilled");
  assert.deepEqual(wiz.moves.map((m) => [m.candidate.edge, m.role]), [
    ["urn:t:step-done", "intentional"], ["urn:t:wizard-done", "required"], ["urn:t:leave-on-done", "required"]
  ]);
  assert.equal(replay(movesModel, { name: "intent" }, [wiz.proposal], instrumentKernel(movesModel).kernel).moves.length, 3);
});

test("Case C: CompositionTransition retains source, leaves siblings untouched, and handles already-current destination", () => {
  const kStart = instrumentKernel(scheduleModel);
  const start = kStart.kernel.open({ entry: "urn:e:site", select: { "urn:j:a": "urn:e:a-nav" } });
  const aStayBefore = journeyIn(start, "urn:j:a").vertexOccurrence;
  const cStayBefore = journeyIn(start, "urn:j:c").vertexOccurrence;

  const nav = runScheduleIntent("C (a-nav)", "baseline-blocked", "intentional-action (Command)", { "urn:j:a": "urn:e:a-nav" }, [
    { kind: "action", match: { command: "urn:c:nav" } }
  ], new Set(["urn:ct:to-b2"]));
  assert.equal(nav.outcome.kind, "fulfilled");
  assert.deepEqual(nav.moves.map((m) => m.candidate.edge), ["urn:ct:to-b2"]);
  assert.equal(journeyIn(nav.configuration, "urn:j:a").vertexOccurrence, aStayBefore);
  assert.equal(journeyIn(nav.configuration, "urn:j:b").vertex, "urn:s:b2");
  assert.equal(journeyIn(nav.configuration, "urn:j:c").vertexOccurrence, cStayBefore);

  // Already-current destination in `schedule.yamlld` (`b` already at `b2`).
  const kSame = instrumentKernel(scheduleModel);
  const openedSame = kSame.kernel.open({ entry: "urn:e:site", select: { "urn:j:a": "urn:e:a-nav", "urn:j:b": "urn:e:b2" } });
  const bStayBefore = journeyIn(openedSame, "urn:j:b").vertexOccurrence;
  const sameRun = runFrom(scheduleModel, openedSame, [{ kind: "action", match: { command: "urn:c:nav" } }], { kernel: kSame.view });
  assert.equal(sameRun.outcome.kind, "fulfilled");
  assert.equal(journeyIn(sameRun.configuration, "urn:j:b").vertexOccurrence, bStayBefore);

  // Already-current destination in `progression.yamlld` (`left-current`).
  const kp = instrumentKernel(progressionModel);
  const pOpen = kp.kernel.open({ entry: "urn:e:site", select: { "urn:j:left": "urn:e:left-current" } });
  const rightStay = journeyIn(pOpen, "urn:j:right").vertexOccurrence;
  const pRun = runFrom(progressionModel, pOpen, [{ kind: "action", match: { command: "urn:c:show-list" } }], { kernel: kp.view });
  assert.equal(pRun.outcome.kind, "fulfilled");
  assert.deepEqual(pRun.moves.map((m) => m.candidate.edge), ["urn:ct:show-list"]);
  assert.equal(journeyIn(pRun.configuration, "urn:j:right").vertexOccurrence, rightStay);
});

test("Case D: observe separates selection fulfillment from required continuations, active invocations, and ObservableConditions", async () => {
  const obs = runScheduleIntent("D (observe, active moves)", "less-or-different-work", "observe", {}, [], new Set());
  assert.equal(obs.outcome.kind, "fulfilled");
  assert.equal(obs.moves.length, 0);
  assert.equal(obs.outcome.lifecycleBlocker, undefined);

  // Even when B branches, A leaves, or A loops, `observe` takes 0 optional moves.
  for (const entries of [{ "urn:j:b": "urn:e:b-branch" }, { "urn:j:a": "urn:e:a-leave" }, { "urn:j:a": "urn:e:a-loop" }] as readonly Readonly<Record<string, string>>[]) {
    const r = runIntent(scheduleModel, { entry: "urn:e:site", select: entries, session: tester }, [], { kernel: instrumentKernel(scheduleModel).view });
    assert.equal(r.outcome.kind, "fulfilled");
    assert.equal(r.moves.length, 0);
  }

  // Pending required exit continuation is NOT silently ignored by `observe`.
  const ks = instrumentKernel(scheduleModel);
  const s0 = ks.kernel.open({ entry: "urn:e:site", select: { "urn:j:a": "urn:e:a-leave" } });
  const step1 = resolve(scheduleModel, s0, { kind: "action", match: { command: "urn:c:leave" } }, { kernel: ks.view });
  assert.equal(step1.kind, "progressed");
  const obsAfterExit = resolve(scheduleModel, step1.after, { kind: "observe" }, { kernel: ks.view });
  assert.equal(obsAfterExit.kind, "progressed");
  assert.equal(obsAfterExit.role, "required");
  assert.equal(obsAfterExit.candidate.edge, "urn:t:after-a");

  // Guarded required exit continuation with missing or all-false guards fails rather than silently fulfilling.
  const gm = await guardedRequiredExitModel();
  const kg = instrumentKernel(gm);
  const g0 = kg.kernel.open({ entry: "urn:e:parent" });
  const g1 = resolve(gm, g0, { kind: "action", match: { command: "urn:c:finish" } }, { kernel: kg.view });
  assert.equal(g1.kind, "progressed");
  const gUnresolved = resolve(gm, g1.after, { kind: "observe" }, { kernel: kg.view });
  assert.equal(gUnresolved.kind, "invalid");
  assert.equal(gUnresolved.code, "condition-conflict");
  const gAllFalse = resolve(gm, g1.after, { kind: "observe" }, {
    kernel: kg.view, context: { intended: [], assumptions: { "urn:cond:ok": false, "urn:cond:err": false } }
  });
  assert.equal(gAllFalse.kind, "invalid");
  assert.equal(gAllFalse.code, "condition-conflict");

  // Open-dialog observation: `observe` marks selection fulfillment WITH explicit `lifecycleBlocker`, while unchanged `replay()` refuses ending.
  const ki = instrumentKernel(invocationModel);
  const dialog = runIntent(invocationModel, { entry: "urn:e:site", session: tester }, [
    { kind: "action", match: { command: "urn:c:share" } }
  ], { kernel: ki.view });
  assert.equal(dialog.outcome.kind, "fulfilled");
  assert.equal(dialog.outcome.lifecycleBlocker?.kind, "constraint");
  assertUnsupported(() => replay(invocationModel, { name: "intent" }, [dialog.proposal], instrumentKernel(invocationModel).kernel), /ends while invocation urn:inv:share .* is active/);

  // Observation-only on `rename-files` satisfies selection (`fulfilled`), while `replay()` still requires witnessing `ObservableCondition` and fixture member.
  const full = withSelection(withMenu(withFiles()));
  const authority = scenarioAuthority(renameModel, undefined, undefined, scenarioMemberOptions(renameModel, { members: renameMembers }));
  const renameObs = runScenarioIntent(renameModel, authority, [[]], { kernel: instrumentKernel(renameModel, full).view });
  assert.equal(renameObs.outcome.kind, "fulfilled");
  assertUnsupported(() => replay(renameModel, { name: "intent" }, [renameObs.proposal], instrumentKernel(renameModel, full).kernel, authority), /unresolved ObservableCondition urn:condition:rename/);
});

test("semantic resolvability vs. execution support is preserved distinctly", () => {
  // Command-backed transition leaving a CompositeState: `resolvable: true`, `supported: false`.
  const km = instrumentKernel(movesModel);
  const m0 = km.kernel.open({ entry: "urn:e:site" });
  const closed = resolve(movesModel, m0, { kind: "action", match: { command: "urn:c:close" } }, { kernel: km.view });
  assert.equal(closed.kind, "progressed");
  assert.equal(closed.candidate.resolvable, true);
  assert.equal(closed.candidate.supported, false);
  assert.match(closed.executionProblem!, /Command-backed Transition leaving a CompositeState is not supported/);
  // `replay()` also accepts it semantically and records `executionProblems` rather than rejecting permission.
  const rep = replay(movesModel, { name: "intent" }, [{
    name: "close",
    steps: [
      { open: { entry: "urn:e:site", session: tester } },
      { move: { rule: closed.candidate.rule, edge: closed.candidate.edge, source: closed.candidate.source, from: closed.candidate.from }, session: tester }
    ]
  }], instrumentKernel(movesModel).kernel);
  assert.equal(rep.moves.length, 1);
  assert.equal(rep.executionProblems.length, 1);

  // Commandless InvokingTransition (`urn:inv:quiet`): `resolvable: true`, `supported: false`.
  const ki = instrumentKernel(invocationModel);
  const i0 = ki.kernel.open({ entry: "urn:e:site", select: { "urn:j:body": "urn:e:body-commandless" } });
  const quiet = resolve(invocationModel, i0, { kind: "action", match: { transition: "urn:inv:quiet" } }, { kernel: ki.view });
  assert.equal(quiet.kind, "progressed");
  assert.equal(quiet.candidate.resolvable, true);
  assert.equal(quiet.candidate.supported, false);
  assert.match(quiet.executionProblem!, /InvokingTransition without a Command/);

  // Leaving a suspended source (`urn:ct:replace-body` while `urn:inv:share` is active): held as unsupported limit (`resolvable: false`).
  const i1 = ki.kernel.open({ entry: "urn:e:site", select: { "urn:j:footer": "urn:e:footer-comp" } });
  const shared = resolve(invocationModel, i1, { kind: "action", match: { command: "urn:c:share" } }, { kernel: ki.view });
  assert.equal(shared.kind, "progressed");
  const replace = resolve(invocationModel, shared.after, { kind: "action", match: { command: "urn:c:replace" } }, { kernel: ki.view });
  assert.equal(replace.kind, "invalid");
  assert.equal(replace.code, "held");
});

test("Case E: rename-files preserves concrete identity, EntrySelector, invocation return, and stays unchanged when Preview/Download/Search are added", async () => {
  const full = withSelection(withMenu(withFiles()));
  const selections: readonly Selection[] = [
    { kind: "action", match: { command: "urn:c:select" } },
    { kind: "action", match: { command: "urn:c:open-options" } },
    { kind: "member" },
    { kind: "action", match: { command: "urn:c:rename" } },
    { kind: "action", match: { command: "urn:c:submit" } }
  ];
  const expected = ["urn:t:select", "urn:t:open-options", "urn:t:option-border", "urn:t:option-border", "urn:t:rename", "urn:t:submit"];

  const runRename = (caseId: string, model: typeof renameModel, workClass: WorkClass) => {
    const kRes = instrumentKernel(model, full);
    const kRep = instrumentKernel(model, full);
    const authority = scenarioAuthority(model, undefined, undefined, scenarioMemberOptions(model, { members: renameMembers }));
    const ran = runScenarioIntent(model, authority, [selections], { kernel: kRes.view });
    assert.equal(ran.outcome.kind, "fulfilled");
    assert.equal(ran.outcome.lifecycleBlocker, undefined);
    assert.deepEqual(ran.moves.map((m) => m.candidate.edge), expected);
    const replayed = replay(model, { name: "intent" }, [ran.proposal], kRep.kernel, authority);
    assert.deepEqual(replayed.moves.map((m) => m.edge), expected);
    const rs = kRes.snapshot();
    const rps = kRep.snapshot();
    rows.push({
      caseId, workClass, selectionLevel: "action (Command) + member",
      callerItems: selections.length,
      callerFields: countSelectionFields(selections),
      outcome: ran.outcome.kind, moves: expected,
      optional: 6, unrelated: 0,
      distinctConfigs: rs.distinctConfigurationsEvaluated.value,
      candEvals: formatDatum(rs.candidateEvaluations),
      lifecycleCalcs: formatDatum(rs.lifecycleCalculations),
      eagerApplies: formatDatum(rs.eagerArrivalApplies),
      schedNonEmpty: 0, conflictChecks: 0,
      replayTakes: rps.takeCalls.value,
      replayDistinctConfigs: rps.distinctConfigurationsEvaluated.value,
      replayCandEvals: formatDatum(rps.candidateEvaluations)
    });
    return { ran, replayed };
  };

  const base = runRename("E (rename, full)", renameModel, "equivalent-work");
  assert.equal(base.ran.moves[0]!.candidate.targetMember?.key, "notes");
  assert.equal(base.ran.moves[4]!.candidate.from.member, "Rename");
  assert.equal(base.ran.moves[4]!.candidate.toEntry, "urn:e:rename-a");
  assert.equal(base.replayed.moves[5]!.invocationReturn?.edge, "urn:t:rename");
  assert.equal(base.replayed.moves[5]!.invocationReturn?.source, base.ran.moves[4]!.candidate.from.vertexOccurrence);
  assert.equal(base.replayed.moves[5]!.invocationReturn?.selectedEntry, "urn:e:rename-a");

  // Extended fixture with Preview (unselected EntrySelector!), Download, and Search sibling: identical 6-move progression.
  const extended = await buildRenameFilesExtended();
  const ext = runRename("E (rename + Preview/Download/Search)", extended, "baseline-blocked");
  assert.deepEqual(ext.replayed.moves.map((m) => m.edge), base.replayed.moves.map((m) => m.edge));
  assert.equal(ext.ran.moves[0]!.candidate.targetMember?.key, "notes");
  assert.equal(ext.ran.moves[4]!.candidate.from.member, "Rename");
  assert.equal(ext.ran.moves[4]!.candidate.toEntry, "urn:e:rename-a");

  // Level-1 explicit transition selection (6 explicit transitions, no `{ kind: "member" }` call) on extended fixture:
  // avoids `memberPath` exploring unrelated sibling `urn:j:search`.
  const explicitTransitions: readonly Selection[] = [
    { kind: "action", match: { transition: "urn:t:select" } },
    { kind: "action", match: { transition: "urn:t:open-options" } },
    { kind: "action", match: { transition: "urn:t:option-border", direction: "forward" } },
    { kind: "action", match: { transition: "urn:t:option-border", direction: "forward" } },
    { kind: "action", match: { transition: "urn:t:rename" } },
    { kind: "action", match: { transition: "urn:t:submit" } }
  ];
  const kExp = instrumentKernel(extended, full);
  const kExpRep = instrumentKernel(extended, full);
  const extAuth = scenarioAuthority(extended, undefined, undefined, scenarioMemberOptions(extended, { members: renameMembers }));
  const extExp = runScenarioIntent(extended, extAuth, [explicitTransitions], { kernel: kExp.view });
  assert.equal(extExp.outcome.kind, "fulfilled");
  assert.deepEqual(replay(extended, { name: "intent" }, [extExp.proposal], kExpRep.kernel, extAuth).moves.map((m) => m.edge), expected);
  rows.push({
    caseId: "E (extended, explicit transitions)", workClass: "baseline-blocked", selectionLevel: "explicit-transition",
    callerItems: explicitTransitions.length, callerFields: countSelectionFields(explicitTransitions),
    outcome: extExp.outcome.kind, moves: expected, optional: 6, unrelated: 0,
    distinctConfigs: kExp.snapshot().distinctConfigurationsEvaluated.value,
    candEvals: formatDatum(kExp.snapshot().candidateEvaluations),
    lifecycleCalcs: formatDatum(kExp.snapshot().lifecycleCalculations),
    eagerApplies: formatDatum(kExp.snapshot().eagerArrivalApplies),
    schedNonEmpty: 0, conflictChecks: 0,
    replayTakes: kExpRep.snapshot().takeCalls.value,
    replayDistinctConfigs: kExpRep.snapshot().distinctConfigurationsEvaluated.value,
    replayCandEvals: formatDatum(kExpRep.snapshot().candidateEvaluations)
  });

  // Cancel outcome under `urn:condition:cancel`.
  const cancelModel = await buildRenameFilesCancel();
  const cancelAuth = scenarioAuthority(cancelModel, undefined, undefined, scenarioMemberOptions(cancelModel, { members: renameMembers }));
  const cancelRun = runScenarioIntent(cancelModel, cancelAuth, [[
    ...selections.slice(0, 4),
    { kind: "action", match: { command: "urn:c:cancel" } }
  ]], { kernel: instrumentKernel(cancelModel, full).view });
  assert.equal(cancelRun.outcome.kind, "fulfilled");
  assert.equal(cancelRun.moves.at(-1)!.candidate.edge, "urn:t:cancel");
  assert.equal(replay(cancelModel, { name: "intent" }, [cancelRun.proposal], instrumentKernel(cancelModel, full).kernel, cancelAuth).moves.length, 6);

  // Also test missing-recognition objective frontier when `structure` is given without `recognition`.
  const kNoRec = instrumentKernel(renameModel, { structure: withFiles().structure });
  const c0 = kNoRec.kernel.open({ entry: "urn:e:app" });
  const auth = scenarioAuthority(renameModel, undefined, undefined, scenarioMemberOptions(renameModel, { members: renameMembers }));
  const miss = resolve(renameModel, c0, { kind: "action", match: { command: "urn:c:select" } }, {
    kernel: kNoRec.view, requirements: stepRequirements(renameModel, auth.steps[0]!, auth.members)
  });
  assert.equal(miss.kind, "missing");
  assert.equal(miss.frontier.kind, "objective");
  assert.equal(miss.frontier.collection, "urn:collection:files");
});

test("regression: already-satisfied `member` selection advances to subsequent selections instead of ending early", () => {
  const alreadyFocused = withSelection(withMenu(withFiles(), "notes", "Rename"));
  const auth = scenarioAuthority(renameModel, undefined, undefined, scenarioMemberOptions(renameModel, { members: renameMembers }));
  const step = auth.steps[0]!;
  const requirements = stepRequirements(renameModel, step, auth.members);
  const context = conditionContextFor(step);
  const selections: readonly Selection[] = [
    { kind: "action", match: { command: "urn:c:select" } },
    { kind: "action", match: { command: "urn:c:open-options" } },
    { kind: "member" },
    { kind: "action", match: { command: "urn:c:rename" } },
    { kind: "action", match: { command: "urn:c:submit" } }
  ];

  // Confirm `resolve()` reports `fulfilled` on the already-satisfied `member` step in isolation.
  const kOne = instrumentKernel(renameModel, alreadyFocused);
  const cfg = kOne.kernel.open({ entry: "urn:e:app" });
  const sub = journeyIn(cfg, "urn:j:app").vertexOccurrence;
  const s1 = resolve(renameModel, cfg, selections[0]!, { kernel: kOne.view, subject: sub, context, requirements });
  assert.equal(s1.kind, "progressed");
  const s2 = resolve(renameModel, s1.after, selections[1]!, { kernel: kOne.view, subject: sub, context, requirements });
  assert.equal(s2.kind, "progressed");
  const atRename = resolve(renameModel, s2.after, selections[2]!, { kernel: kOne.view, subject: sub, context, requirements });
  assert.equal(atRename.kind, "fulfilled");

  // Confirm `runScenarioIntent()` / `runFrom()` advances past `member` and still executes `rename` and `submit`.
  const ran = runScenarioIntent(renameModel, auth, [selections], { kernel: instrumentKernel(renameModel, alreadyFocused).view });
  assert.equal(ran.outcome.kind, "fulfilled");
  const expected = ["urn:t:select", "urn:t:open-options", "urn:t:rename", "urn:t:submit"];
  assert.deepEqual(ran.moves.map((m) => m.candidate.edge), expected);
  assert.deepEqual(replay(renameModel, { name: "intent" }, [ran.proposal], instrumentKernel(renameModel, alreadyFocused).kernel, auth).moves.map((m) => m.edge), expected);

  // Also confirm a `member` selection with empty requirements advances to a trailing `action`.
  const ks = instrumentKernel(scheduleModel);
  const r = runIntent(scheduleModel, { entry: "urn:e:site", session: tester }, [
    { kind: "member" },
    { kind: "action", match: { command: "urn:c:a1" } }
  ], { kernel: ks.view });
  assert.equal(r.outcome.kind, "fulfilled");
  assert.deepEqual(r.moves.map((m) => m.candidate.edge), ["urn:t:a1"]);
});

test("Case F: intentional repetition succeeds; cyclic unreachable probe terminates as non-progressing", () => {
  const loop = runScheduleIntent("F (loop 3x)", "baseline-blocked", "intentional-action (Command)", { "urn:j:a": "urn:e:a-loop" }, [
    { kind: "action", match: { command: "urn:c:loop" } },
    { kind: "action", match: { command: "urn:c:loop" } },
    { kind: "action", match: { command: "urn:c:loop" } }
  ], new Set(["urn:t:loop-there", "urn:t:loop-back"]));
  assert.equal(loop.outcome.kind, "fulfilled");
  assert.deepEqual(loop.moves.map((m) => m.candidate.edge), ["urn:t:loop-there", "urn:t:loop-back", "urn:t:loop-there"]);
  assert.equal(journeyIn(loop.configuration, "urn:j:b").vertex, "urn:s:b0");

  const self = runScheduleIntent("F (self 2x)", "baseline-blocked", "intentional-action (Command)", { "urn:j:a": "urn:e:a-self" }, [
    { kind: "action", match: { command: "urn:c:self" } },
    { kind: "action", match: { command: "urn:c:self" } }
  ], new Set(["urn:t:a-self"]));
  assert.equal(self.outcome.kind, "fulfilled");
  assert.notEqual(self.moves[0]!.candidate.from.vertexOccurrence, self.moves[1]!.candidate.from.vertexOccurrence);

  // Repeated `CompositionTransition` to an already-current target in `progression.yamlld`.
  const kp = instrumentKernel(progressionModel);
  const p0 = kp.kernel.open({ entry: "urn:e:site", select: { "urn:j:left": "urn:e:left-current" } });
  const p2 = runFrom(progressionModel, p0, [
    { kind: "action", match: { command: "urn:c:show-list" } },
    { kind: "action", match: { command: "urn:c:show-list" } }
  ], { kernel: kp.view });
  assert.equal(p2.outcome.kind, "fulfilled");
  assert.equal(p2.moves.length, 2);

  // Explicit `maxMoves` budget stops oversized runs safely.
  const capped = runIntent(scheduleModel, { entry: "urn:e:site", select: { "urn:j:a": "urn:e:a-self" }, session: tester }, [
    { kind: "action", match: { command: "urn:c:self" } },
    { kind: "action", match: { command: "urn:c:self" } },
    { kind: "action", match: { command: "urn:c:self" } }
  ], { kernel: instrumentKernel(scheduleModel).view, maxMoves: 2 });
  assert.equal(capped.outcome.kind, "invalid");
  assert.equal(capped.outcome.code, "limit-exceeded");

  // Non-progressing single-objective probe inside the cyclic subgraph terminates cleanly.
  const kl = instrumentKernel(scheduleModel);
  const l0 = kl.kernel.open({ entry: "urn:e:site", select: { "urn:j:a": "urn:e:a-loop" } });
  const unreachable = findUniquePath(scheduleModel, l0, { command: "urn:c:a2" }, { kernel: kl.view, subject: journeyIn(l0, "urn:j:a").id });
  assert.equal(unreachable.kind, "invalid");
  assert.equal(unreachable.stats.truncated, false);
});

test("Case G: insufficient intention reports ambiguity regardless of serialization order; checks minimum discriminators", async () => {
  // (i) Identical Graph + Scenario + Step + Conditions (`publish` vs `delete`): empty match is ambiguous; Command disambiguates.
  for (const reverse of [false, true]) {
    const m = await publishOrDeleteModel(reverse);
    const k = instrumentKernel(m);
    const c0 = k.kernel.open({ entry: "urn:e:app" });
    const amb = resolve(m, c0, { kind: "action", match: {} }, { kernel: k.view });
    assert.equal(amb.kind, "ambiguous");
    assert.deepEqual(amb.candidates.map((c) => c.edge).sort(), ["urn:t:delete", "urn:t:publish"]);
    const pub = resolve(m, c0, { kind: "action", match: { command: "urn:c:publish" } }, { kernel: k.view });
    assert.equal(pub.kind, "progressed");
    assert.equal(pub.candidate.edge, "urn:t:publish");
  }

  // (ii) Same Command across two co-present siblings: `command` alone is ambiguous; adding `journey` (or `state`) disambiguates.
  for (const reverse of [false, true]) {
    const m = await sharedCommandSiblingsModel(reverse);
    const k = instrumentKernel(m);
    const c0 = k.kernel.open({ entry: "urn:e:app" });
    const amb = resolve(m, c0, { kind: "action", match: { command: "urn:c:next" } }, { kernel: k.view });
    assert.equal(amb.kind, "ambiguous");
    assert.deepEqual(amb.candidates.map((c) => c.edge).sort(), ["urn:t:left-next", "urn:t:right-next"]);
    const byJourney = resolve(m, c0, { kind: "action", match: { command: "urn:c:next", journey: "urn:j:right" } }, { kernel: k.view });
    assert.equal(byJourney.kind, "progressed");
    assert.equal(byJourney.candidate.edge, "urn:t:right-next");
    const byState = resolve(m, c0, { kind: "action", match: { command: "urn:c:next", state: "urn:s:l0" } }, { kernel: k.view });
    assert.equal(byState.kind, "progressed");
    assert.equal(byState.candidate.edge, "urn:t:left-next");
  }

  // (iii) Same Command on two unguarded transitions from the same State: `transition`, `target`, or `effect` disambiguates.
  for (const reverse of [false, true]) {
    const m = await sharedCommandSameStateModel(reverse);
    const k = instrumentKernel(m);
    const c0 = k.kernel.open({ entry: "urn:e:app" });
    const amb = resolve(m, c0, { kind: "action", match: { command: "urn:c:open", journey: "urn:j:main", state: "urn:s:s0" } }, { kernel: k.view });
    assert.equal(amb.kind, "ambiguous");
    assert.equal(resolve(m, c0, { kind: "action", match: { transition: "urn:t:open-a" } }, { kernel: k.view }).kind, "progressed");
    assert.equal(resolve(m, c0, { kind: "action", match: { command: "urn:c:open", target: "urn:s:b" } }, { kernel: k.view }).kind, "progressed");
    const byEffect = resolve(m, c0, { kind: "action", match: { command: "urn:c:open", effect: "urn:eff:edit" } }, { kernel: k.view });
    assert.equal(byEffect.kind, "progressed");
    assert.equal(byEffect.candidate.edge, "urn:t:open-b");
  }

  // (iv) `schedule.yamlld` `b-branch` invariant under node/subjourney reversal.
  for (const m of [scheduleModel, await reversedScheduleModel()]) {
    const k = instrumentKernel(m);
    const c0 = k.kernel.open({ entry: "urn:e:site", select: { "urn:j:b": "urn:e:b-branch" } });
    const amb = resolve(m, c0, { kind: "action", match: { journey: "urn:j:b" } }, { kernel: k.view });
    assert.equal(amb.kind, "ambiguous");
    assert.deepEqual(amb.candidates.map((c) => c.edge).sort(), ["urn:t:by", "urn:t:bz"]);
  }

  // (v) Unrelated sibling with unidentified arrival does NOT block `action` in sibling A when scoped to A or matching A.
  const sib = await siblingUnidentifiedArrivalModel();
  const ks = instrumentKernel(sib);
  const sc0 = ks.kernel.open({ entry: "urn:e:app" });
  const movedA = resolve(sib, sc0, { kind: "action", match: { command: "urn:c:a1" } }, { kernel: ks.view });
  assert.equal(movedA.kind, "progressed");
  assert.equal(movedA.candidate.edge, "urn:t:a1");
});

test("Case H: Command is distinct from Condition; preserves ConditionalTransitionSet and ignores unrelated eligible Commands", async () => {
  const base = "https://example.com/ujg/scenario/reuse";
  const iri = (frag: string) => `${base}${frag}`;
  const assumptions = {
    steps: [
      { stepPath: [iri("#shipping-address"), iri("#enter-address")], conditions: { [iri("#express")]: true } },
      { stepPath: [iri("#billing-address"), iri("#enter-address")], conditions: { [iri("#standard")]: true } }
    ]
  };
  const auth = scenarioAuthority(conditionalModel, iri("#checkout"), assumptions);
  const perStep: readonly (readonly Selection[])[] = [
    [{ kind: "action", match: { command: iri("#continue-address") } }, { kind: "action", match: { command: iri("#save-address") } }],
    [{ kind: "action", match: { command: iri("#continue-address") } }, { kind: "action", match: { command: iri("#save-address") } }]
  ];
  const khRes = instrumentKernel(conditionalModel);
  const khRep = instrumentKernel(conditionalModel);
  const ran = runScenarioIntent(conditionalModel, auth, perStep, { kernel: khRes.view });
  assert.equal(ran.outcome.kind, "fulfilled");
  const expected = [
    iri("#choose-express"), iri("#save-express-shipping"), iri("#to-billing"),
    iri("#choose-standard"), iri("#save-standard-billing"), iri("#to-review")
  ];
  assert.deepEqual(ran.moves.map((m) => m.candidate.edge), expected);
  assert.deepEqual(replay(conditionalModel, { name: "intent" }, [ran.proposal], khRep.kernel, auth).moves.map((m) => m.edge), expected);
  rows.push({
    caseId: "H (checkout 2-step)", workClass: "equivalent-work", selectionLevel: "intentional-action (Command)",
    callerItems: 4, callerFields: 4, outcome: ran.outcome.kind, moves: expected,
    optional: 4, unrelated: 0,
    distinctConfigs: khRes.snapshot().distinctConfigurationsEvaluated.value,
    candEvals: formatDatum(khRes.snapshot().candidateEvaluations),
    lifecycleCalcs: formatDatum(khRes.snapshot().lifecycleCalculations),
    eagerApplies: formatDatum(khRes.snapshot().eagerArrivalApplies),
    schedNonEmpty: 0, conflictChecks: 0,
    replayTakes: khRep.snapshot().takeCalls.value,
    replayDistinctConfigs: khRep.snapshot().distinctConfigurationsEvaluated.value,
    replayCandEvals: formatDatum(khRep.snapshot().candidateEvaluations)
  });

  // Extended fixture: unrelated eligible Command `#help` (even intended!) is NOT selected; unrelated unresolved set does not block `#continue-address`.
  const ext = await buildConditionalWithUnrelated();
  const ke = instrumentKernel(ext);
  const e0 = ke.kernel.open({ entry: iri("#account-entry") });
  const pickExpress = resolve(ext, e0, { kind: "action", match: { command: iri("#continue-address") } }, {
    kernel: ke.view,
    context: { intended: [iri("#help-available")], assumptions: { [iri("#express")]: true } }
  });
  assert.equal(pickExpress.kind, "progressed");
  assert.equal(pickExpress.candidate.edge, iri("#choose-express"));

  // Missing relevant circumstances -> `unresolved-guard`.
  const missing = resolve(ext, e0, { kind: "action", match: { command: iri("#continue-address") } }, {
    kernel: ke.view, context: { intended: [iri("#help-available")], assumptions: {} }
  });
  assert.equal(missing.kind, "invalid");
  assert.equal(missing.code, "unresolved-guard");

  // Contradictory circumstances: competing positives in `#delivery-speed`, and intended + assumed-false.
  const competing = resolve(ext, e0, { kind: "action", match: { command: iri("#continue-address") } }, {
    kernel: ke.view, context: { intended: [], assumptions: { [iri("#express")]: true, [iri("#standard")]: true } }
  });
  assert.equal(competing.kind, "invalid");
  assert.equal(competing.code, "condition-conflict");

  const contradicted = resolve(ext, e0, { kind: "action", match: { command: iri("#continue-address") } }, {
    kernel: ke.view, context: { intended: [iri("#express")], assumptions: { [iri("#express")]: false } }
  });
  assert.equal(contradicted.kind, "invalid");
  assert.equal(contradicted.code, "condition-conflict");

  // Unrelated conflicted ConditionalTransitionSet `#other-set`: scoped closure in `resolve()` permits `#continue-address`,
  // whereas full-step `replay()` rejects the proposal because `replay()` evaluates all `stepCandidates` globally.
  const unrelatedConflict = resolve(ext, e0, { kind: "action", match: { command: iri("#continue-address") } }, {
    kernel: ke.view, context: { intended: [], assumptions: { [iri("#express")]: true, [iri("#cond-other-a")]: true, [iri("#cond-other-b")]: true } }
  });
  assert.equal(unrelatedConflict.kind, "progressed");
  const conflictAuth = scenarioAuthority(ext, iri("#checkout"), {
    steps: [
      { stepPath: [iri("#shipping-address"), iri("#enter-address")], conditions: { [iri("#express")]: true, [iri("#cond-other-a")]: true, [iri("#cond-other-b")]: true } },
      { stepPath: [iri("#billing-address"), iri("#enter-address")], conditions: { [iri("#standard")]: true } }
    ]
  });
  const conflictRun = runScenarioIntent(ext, conflictAuth, perStep, { kernel: instrumentKernel(ext).view });
  assert.equal(conflictRun.outcome.kind, "fulfilled");
  assertUnsupported(() => replay(ext, { name: "intent" }, [conflictRun.proposal], instrumentKernel(ext).kernel, conflictAuth), /competing expected-true transitions/);
});

test("Case J (standalone investigative probe): finds unique multi-step path, reports ambiguity on diamonds/unequal forks, and exposes naive sibling interleaving", async () => {
  // (1) `rename-files.yamlld` (complete representation): finds all 4 intermediate moves to `urn:c:rename`.
  const full = withSelection(withMenu(withFiles()));
  const auth = scenarioAuthority(renameModel, undefined, undefined, scenarioMemberOptions(renameModel, { members: renameMembers }));
  const step = auth.steps[0]!;
  const kr = instrumentKernel(renameModel, full);
  const r0 = kr.kernel.open({ entry: "urn:e:app" });
  const toRename = findUniquePath(renameModel, r0, { command: "urn:c:rename" }, {
    kernel: kr.view,
    subject: journeyIn(r0, "urn:j:app").vertexOccurrence,
    context: conditionContextFor(step),
    requirements: stepRequirements(renameModel, step, auth.members)
  });
  assert.equal(toRename.kind, "unique");
  assert.deepEqual(toRename.path.map((c) => c.edge), ["urn:t:select", "urn:t:open-options", "urn:t:option-border", "urn:t:option-border", "urn:t:rename"]);
  const krs = kr.snapshot();
  rows.push({
    caseId: "J (probe -> rename)", workClass: "less-or-different-work", selectionLevel: "objective-probe (Command)",
    callerItems: 1, callerFields: 1,
    outcome: toRename.kind, moves: toRename.path.map((c) => c.edge),
    optional: 5, unrelated: 0,
    distinctConfigs: krs.distinctConfigurationsEvaluated.value,
    candEvals: formatDatum(krs.candidateEvaluations),
    lifecycleCalcs: formatDatum(krs.lifecycleCalculations),
    eagerApplies: formatDatum(krs.eagerArrivalApplies),
    schedNonEmpty: 0, conflictChecks: 0,
    replayTakes: 0, replayDistinctConfigs: 0, replayCandEvals: "0*",
    probePopped: toRename.stats.popped, probeGenerated: toRename.stats.generated
  });

  // (2) `schedule.yamlld` `a-pre` scoped to `urn:j:a`: uniquely finds `[a-pre, a-leave]`.
  const ks = instrumentKernel(scheduleModel);
  const s0 = ks.kernel.open({ entry: "urn:e:site", select: { "urn:j:a": "urn:e:a-pre" } });
  const scopedLeave = findUniquePath(scheduleModel, s0, { command: "urn:c:leave" }, { kernel: ks.view, subject: journeyIn(s0, "urn:j:a").id });
  assert.equal(scopedLeave.kind, "unique");
  assert.deepEqual(scopedLeave.path.map((c) => c.edge), ["urn:t:a-pre", "urn:t:a-leave"]);

  // (3) Naive probe WITHOUT sibling scoping on `schedule.yamlld` `a-pre` (subject = whole page): returns `ambiguous` because B's `b1` can interleave.
  const ks2 = instrumentKernel(scheduleModel);
  const s0b = ks2.kernel.open({ entry: "urn:e:site", select: { "urn:j:a": "urn:e:a-pre" } });
  const unscopedLeave = findUniquePath(scheduleModel, s0b, { command: "urn:c:leave" }, { kernel: ks2.view });
  assert.equal(unscopedLeave.kind, "ambiguous");
  assert.equal(unscopedLeave.paths.length, 2);
  if (printMetricsEnabled()) console.log("CASE_J_UNSCOPED_LEAVE:", JSON.stringify(unscopedLeave.paths.map((p) => p.map((c) => c.edge))));

  // (4) Naive probe on `renameFilesExtended`: `urn:j:search`'s `urn:t:search` interleaves with `rename` -> `ambiguous` (honest limitation, not patched).
  const ext = await buildRenameFilesExtended();
  const extAuth = scenarioAuthority(ext, undefined, undefined, scenarioMemberOptions(ext, { members: renameMembers }));
  const extStep = extAuth.steps[0]!;
  const ke = instrumentKernel(ext, full);
  const e0 = ke.kernel.open({ entry: "urn:e:app" });
  const extProbe = findUniquePath(ext, e0, { command: "urn:c:rename" }, {
    kernel: ke.view,
    subject: journeyIn(e0, "urn:j:app").vertexOccurrence,
    context: conditionContextFor(extStep),
    requirements: stepRequirements(ext, extStep, extAuth.members)
  });
  assert.equal(extProbe.kind, "ambiguous");
  if (printMetricsEnabled()) console.log("CASE_J_EXT_RENAME:", JSON.stringify(extProbe.paths.map((p) => p.map((c) => c.edge))));

  // (5) Equal-length diamond, converging diamond, and unequal-length fork (1 vs 2) all report `ambiguous` (never silently choosing shortest).
  for (const [label, build] of [["diamond", diamondModel], ["converging", convergingDiamondModel], ["unequal", unequalForkModel]] as const) {
    const m = await build();
    const k = instrumentKernel(m);
    const c0 = k.kernel.open({ entry: "urn:e:main" });
    const res = findUniquePath(m, c0, { target: "urn:s:goal" }, { kernel: k.view });
    assert.equal(res.kind, "ambiguous", label);
    assert.equal(res.paths.length, 2, label);
    if (label === "unequal") {
      assert.deepEqual(res.paths.map((p) => p.length).sort((a, b) => a - b), [1, 2]);
    }
  }

  // (6) Truncated search fails closed as `invalid` even when a shorter path exists within budget.
  const uf = await unequalForkModel();
  const ku = instrumentKernel(uf);
  const u0 = ku.kernel.open({ entry: "urn:e:main" });
  const cut = findUniquePath(uf, u0, { target: "urn:s:goal" }, { kernel: ku.view, limits: { maxDepth: 1, maxConfigurations: 10 } });
  assert.equal(cut.kind, "invalid");
  assert.equal(cut.stats.truncated, true);
  assert.equal(cut.stats.foundCount, 1);
});

test.after(async () => {
  if (!printMetricsEnabled()) return;
  console.log("\n=== EXPERIMENTAL METRICS (resolve kernel; * = inferred, <= = upper bound) ===");
  for (const row of rows) console.log(JSON.stringify(row));
  const pkgRoot = fileURLToPath(new URL("../../", import.meta.url));
  const baselineFiles = [
    "src/planner/resolvers/scenario/resolve.ts",
    "src/planner/resolvers/scenario/progression.ts",
    "src/planner/resolvers/scenario/scheduling.ts",
    "src/planner/resolvers/scenario/members.ts",
    "src/graph/footprint.ts",
    "src/planner/frontier.ts",
    "src/planner/history.ts",
    "src/planner/members.ts",
    "src/planner/search.ts",
    "src/planner/kernel.ts",
    "src/planner/authority.ts",
    "src/planner/replay.ts",
    "src/graph/kernel.ts",
    "src/graph/lifecycle.ts",
    "src/graph/candidates.ts",
    "src/graph/configuration.ts",
    "src/graph/movement.ts",
    "src/graph/invocation.ts",
    "src/graph/scope.ts",
    "src/graph/concrete.ts"
  ];
  const spikeFiles = [
    "test/spike/resolver.ts",
    "test/spike/measure.ts",
    "test/spike/fixtures.ts"
  ];
  console.log("\n=== LOC BREAKDOWN (raw / code-non-blank-non-comment) ===");
  for (const entry of [...await countLoc(pkgRoot, baselineFiles), ...await countLoc(pkgRoot, spikeFiles)]) {
    console.log(JSON.stringify(entry));
  }
});
