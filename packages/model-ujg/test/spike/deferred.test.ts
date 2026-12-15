// Step 4 — Minimal deferred realization / incremental continuation tests (Case I1–I8).
// Keeps all four cost buckets strictly separate (1: incremental resolution, 2: incremental
// validation, 3: final independent replay, 4: test-only reference oracle) and asserts only
// semantic correctness and neutral harness sanity (never positive benchmark direction).
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { digestOf } from "@journey-mesh/plugin/node";

import { integrate } from "../../src/acquisition.js";
import type { UjgDocument } from "../../src/document.js";
import { candidateRef } from "../../src/graph/candidates.js";
import { invokingSource, sealed, withJourney, type Configuration } from "../../src/graph/configuration.js";
import { scopeOf, type ConcreteScope } from "../../src/graph/position.js";
import { loadUjgDocumentGraph } from "../../src/imports.js";
import type { UjgModel } from "../../src/model/model.js";
import { scenarioAuthority, stepProvenance, stepRequirements, type ScenarioAuthority } from "../../src/planner/authority.js";
import { conditionContextFor } from "../../src/planner/conditions.js";
import { noContinuation, type Resolved } from "../../src/planner/history.js";
import { replay } from "../../src/planner/replay.js";
import type { PathProposal, SessionKey } from "../../src/planner/resolver.js";
import { scenarioMemberOptions } from "../../src/planner/resolvers/scenario/members.js";
import { scenarioResolver, walk } from "../../src/planner/resolvers/scenario/resolve.js";
import type { RepresentationInput } from "../../src/representation.js";
import { buildUjgModel } from "../../src/versions/ed/build.js";
import { borders, fileMember, filesScope, optionMember, optionsScope } from "../support/concrete.js";
import { acquire as acquireFilesMenu, askedOf } from "../support/files-page.js";
import { readFixture } from "../support/observable.js";
import { option as renameOption, optionsScope as renameOptionsScope, renameFiles } from "../support/renaming.js";
import { refineConfiguration, runIncremental, verifyRefinedConfiguration, type RefinementRecord, type ValidationStats } from "./continue.js";
import {
  buildRenameFilesExtended, concreteFiles, fileRepresentation, filesMenu, filesMenuPage, invokedFrontierModel, journeyIn,
  memberOptions, renameMembers, renameModel, siblingArrivalAndEnteringModel,
  siblingUnidentifiedArrivalModel, tester, withFiles, withMenu, withSelection
} from "./fixtures.js";
import { countLoc, instrumentKernel, instrumentPolicies, printMetricsEnabled, type InstrumentedKernel } from "./measure.js";
import { resolve, type Selection } from "./resolver.js";

const appSession: SessionKey = { personaId: "urn:persona", touchpointId: "urn:touchpoint" };
const renameSelections: readonly Selection[] = [
  { kind: "action", match: { command: "urn:c:select" } },
  { kind: "action", match: { command: "urn:c:open-options" } },
  { kind: "member" },
  { kind: "action", match: { command: "urn:c:rename" } },
  { kind: "action", match: { command: "urn:c:submit" } }
];
const expectedRenameEdges = [
  "urn:t:select", "urn:t:open-options", "urn:t:option-border", "urn:t:option-border", "urn:t:rename", "urn:t:submit"
];

const assertSane = (value: number, label: string) =>
  assert.ok(Number.isInteger(value) && value >= 0, `${label} must be a non-negative integer, got ${value}`);

const snapshotConfiguration = (cfg: Configuration) => ({
  next: cfg.next,
  journeys: [...cfg.journeys.entries()].sort(([a], [b]) => a.localeCompare(b)),
  composites: [...cfg.composites.entries()].sort(([a], [b]) => a.localeCompare(b))
});

function sumKernels(kernels: readonly InstrumentedKernel[]) {
  const snaps = kernels.map((k) => k.snapshot());
  const add = (pick: (s: ReturnType<InstrumentedKernel["snapshot"]>) => number) => snaps.reduce((acc, s) => acc + pick(s), 0);
  return {
    open: add((s) => s.open.value),
    distinctConfigs: add((s) => s.distinctConfigurationsEvaluated.value),
    candEvals: add((s) => s.candidateEvaluations.value),
    lifecycleCalcs: add((s) => s.lifecycleCalculations.value),
    eagerApplies: add((s) => s.eagerArrivalApplies.value),
    applyCalls: add((s) => s.applyCalls.value),
    takeCalls: add((s) => s.takeCalls.value)
  };
}

function sumValidation(refinements: readonly RefinementRecord[], initialRepChecks: number) {
  const add = (pick: (s: ValidationStats) => number) => refinements.reduce((acc, r) => acc + pick(r.stats), 0);
  return {
    refinements: refinements.length,
    representationChecks: initialRepChecks + add((s) => s.representationChecks),
    integrateCalls: refinements.reduce((acc, r) => acc + r.integrateCalls, 0),
    monotonicityEntriesChecked: add((s) => s.monotonicityEntriesChecked),
    staysChecked: add((s) => s.staysChecked),
    compositesChecked: add((s) => s.compositesChecked),
    invocationsChecked: add((s) => s.invocationsChecked),
    unsolicitedArrivalChecks: add((s) => s.unsolicitedArrivalChecks)
  };
}

/**
 * Test-only reference oracle (Bucket 4): for each intermediate refinement, re-open from scratch
 * with `rec.nextInput`, re-apply every prior move via `kernel.apply`, and verify exact
 * `Configuration` identity/member/composite parity with `rec.after`. Optionally also replay each
 * intermediate frontier proposal and verify `noContinuation` across stages.
 */
function runStageOracle(
  model: UjgModel,
  refinements: readonly RefinementRecord[],
  finalResolved: Resolved,
  session: SessionKey,
  authority?: ScenarioAuthority,
  checkIntermediateReplay = true
) {
  const kernels: InstrumentedKernel[] = [];
  let noContinuationCalls = 0;
  let previous: Resolved | undefined;

  for (const rec of refinements) {
    const kFresh = instrumentKernel(model, rec.nextInput);
    kernels.push(kFresh);
    const first = rec.stepsBefore[0]!;
    assert.ok("open" in first);
    let cfg = kFresh.kernel.open(first.open);
    for (const step of rec.stepsBefore.slice(1)) {
      assert.ok("move" in step);
      const match = kFresh.view.permittedMoves(cfg).find((c) => JSON.stringify(candidateRef(c)) === JSON.stringify(step.move));
      assert.ok(match, `oracle stage ${rec.stage}: could not find move ${step.move.edge}`);
      cfg = kFresh.kernel.apply(cfg, match);
    }
    assert.deepEqual(snapshotConfiguration(rec.after), snapshotConfiguration(cfg), `oracle stage ${rec.stage}: Configuration diverged from fresh open/apply`);

    if (checkIntermediateReplay) {
      const kRep = instrumentKernel(model, rec.previousInput);
      kernels.push(kRep);
      const prefix: PathProposal = { name: authority?.scenario ?? "incremental", steps: rec.stepsBefore, frontier: { session, ...rec.frontier } };
      const replayed = replay(model, { name: "intent" }, [prefix], kRep.kernel, authority);
      assert.deepEqual(replayed.frontier, prefix.frontier);
      const now: Resolved = { history: replayed.history, ...(replayed.frontier ? { frontier: replayed.frontier } : {}) };
      if (previous) {
        noContinuationCalls++;
        assert.equal(noContinuation(previous, now), undefined, `oracle stage ${rec.stage}: noContinuation failed`);
      }
      previous = now;
    }
  }
  if (checkIntermediateReplay && previous) {
    noContinuationCalls++;
    assert.equal(noContinuation(previous, finalResolved), undefined, "oracle final: noContinuation failed");
  }
  return { ...sumKernels(kernels), noContinuationCalls };
}

/** Measure baseline staged whole-path resolution + replay + `noContinuation` for a sequence of representations. */
function measureBaselineStages(
  model: UjgModel,
  authority: ScenarioAuthority,
  stages: readonly RepresentationInput[],
  rootEntry = "urn:e:app",
  rootJourney = "urn:j:app"
) {
  const resolver = scenarioResolver({}, authority);
  const resKernels: InstrumentedKernel[] = [];
  const repKernels: InstrumentedKernel[] = [];
  const frontiers: Array<string | undefined> = [];
  let schedNonEmpty = 0;
  let conflictChecks = 0;
  let noContinuationCalls = 0;
  let previous: Resolved | undefined;
  let lastResult: ReturnType<typeof replay> | undefined;
  const step = authority.steps[0]!;

  for (const stage of stages) {
    const kRes = instrumentKernel(model, stage);
    const kRep = instrumentKernel(model, stage);
    resKernels.push(kRes);
    repKernels.push(kRep);
    const proposals = resolver.resolve({ model, kernel: kRes.view });
    const result = replay(model, resolver, proposals, kRep.kernel, authority);
    const now: Resolved = { history: result.history, ...(result.frontier ? { frontier: result.frontier } : {}) };
    if (previous) {
      noContinuationCalls++;
      assert.equal(noContinuation(previous, now), undefined);
    }
    previous = now;
    lastResult = result;
    frontiers.push(result.frontier?.kind);

    const kWalk = instrumentKernel(model, stage);
    const pWalk = instrumentPolicies();
    const opened = kWalk.kernel.open({ entry: rootEntry });
    walk(model, opened, journeyIn(opened, rootJourney).vertexOccurrence, pWalk.policies, undefined, kWalk.view, conditionContextFor(step), stepRequirements(model, step, authority.members));
    schedNonEmpty += pWalk.snapshot().schedulingNonEmptyCalls.value;
    conflictChecks += pWalk.snapshot().conflictChecks.value;
  }

  return {
    stages: stages.length,
    frontiers,
    resolve: sumKernels(resKernels),
    replay: sumKernels(repKernels),
    schedNonEmpty,
    conflictChecks,
    noContinuationCalls,
    lastResult: lastResult!
  };
}

const bucketRows: Record<string, unknown>[] = [];

test("I1: rename-files continues incrementally from one open() across entering -> arrival -> selection -> complete", () => {
  const authority = scenarioAuthority(renameModel, undefined, undefined, scenarioMemberOptions(renameModel, { members: renameMembers }));
  const step = authority.steps[0]!;
  const provenance = stepProvenance(step);
  const stageInputs: readonly RepresentationInput[] = [
    {}, withFiles(), withMenu(withFiles()), withSelection(withMenu(withFiles()))
  ];

  // Bucket 1: incremental resolution kernels.
  const b1Kernels: InstrumentedKernel[] = [];
  let stageCursor = 0;
  const ran = runIncremental(renameModel, { entry: "urn:e:app", session: appSession }, renameSelections, () => {
    stageCursor++;
    return { representation: stageInputs[stageCursor]! };
  }, {
    initial: stageInputs[0]!,
    name: authority.scenario,
    provenance,
    subjectComposite: "urn:s:frame",
    context: conditionContextFor(step),
    requirements: stepRequirements(renameModel, step, authority.members),
    makeKernel: (input) => {
      const k = instrumentKernel(renameModel, input);
      b1Kernels.push(k);
      return k.view;
    }
  });

  assert.equal(ran.outcome.kind, "fulfilled", ran.refinementFailure);
  assert.equal(ran.outcome.lifecycleBlocker, undefined);
  assert.equal(ran.initialOpenCalls, 1);
  assert.equal(ran.kernelCreations, 4);
  assert.equal(ran.refinements.length, 3);
  assert.deepEqual(ran.refinements.map((r) => r.frontier.kind), ["entering", "arrival", "selection"]);
  assert.deepEqual(ran.moves.map((m) => m.candidate.edge), expectedRenameEdges);
  assert.equal(ran.moves[0]!.candidate.targetMember?.key, "notes");
  assert.equal(ran.moves[3]!.candidate.targetMember?.key, "Rename");
  assert.equal(ran.moves[4]!.candidate.toEntry, "urn:e:rename-a");

  // Bucket 3: single final independent replay over complete representation.
  const kFinal = instrumentKernel(renameModel, stageInputs[3]!);
  const finalReplay = replay(renameModel, { name: "intent" }, [ran.proposal], kFinal.kernel, authority);
  assert.equal(finalReplay.frontier, undefined);
  assert.deepEqual(finalReplay.moves.map((m) => m.edge), expectedRenameEdges);
  assert.equal(finalReplay.moves[5]!.invocationReturn?.position?.member, "Rename");
  assert.equal(finalReplay.moves[5]!.invocationReturn?.sourceCurrent, true);

  // Baseline 4-stage comparison + exact ResolutionHistory & digest parity.
  const base = measureBaselineStages(renameModel, authority, stageInputs);
  assert.deepEqual(base.frontiers, ["entering", "arrival", "selection", undefined]);
  assert.deepEqual(finalReplay.history, base.lastResult.history);
  assert.equal(digestOf(finalReplay.history), digestOf(base.lastResult.history));

  // Bucket 4: test-only intermediate reference oracle (fresh open/apply + intermediate replay + noContinuation).
  const b4 = runStageOracle(renameModel, ran.refinements, { history: finalReplay.history }, appSession, authority, true);

  // Also measure per-stage replay cost (what replay alone costs if a caller still calls replay() at every frontier).
  const perStageReplayKernels: InstrumentedKernel[] = [];
  for (const rec of ran.refinements) {
    const k = instrumentKernel(renameModel, rec.previousInput);
    perStageReplayKernels.push(k);
    replay(renameModel, { name: "intent" }, [{ name: authority.scenario, steps: rec.stepsBefore, frontier: { session: appSession, ...rec.frontier } }], k.kernel, authority);
  }
  const perStageReplay = sumKernels([...perStageReplayKernels, kFinal]);
  assert.equal(perStageReplay.takeCalls, base.replay.takeCalls);

  const b1 = sumKernels(b1Kernels);
  const b2 = sumValidation(ran.refinements, 1);
  const b3 = sumKernels([kFinal]);
  assert.equal(b1.open, 1);
  assertSane(b1.applyCalls, "I1.b1.applyCalls");
  assertSane(b1.distinctConfigs, "I1.b1.distinctConfigs");
  assertSane(b2.monotonicityEntriesChecked, "I1.b2.mono");
  assertSane(b3.distinctConfigs, "I1.b3.distinctConfigs");
  assertSane(b4.distinctConfigs, "I1.b4.distinctConfigs");

  bucketRows.push({
    caseId: "I1 (rename-files)",
    baseline: { stages: base.stages, resolve: base.resolve, replay: base.replay, schedNonEmpty: base.schedNonEmpty, conflictChecks: base.conflictChecks, noContinuationCalls: base.noContinuationCalls, repChecks: base.stages },
    bucket1_incrementalResolve: { ...b1, kernelCreations: ran.kernelCreations, committedMoves: ran.moves.length },
    bucket2_incrementalValidation: b2,
    bucket3_finalReplay: b3,
    bucket3_ifPerStageReplay: { ...perStageReplay, noContinuationCalls: ran.refinements.length },
    bucket4_testOnlyOracle: b4
  });

  // Already-focused arrival (`focused = "Rename"`): binds Rename on arrival, skips `option-border` moves via pre-Step-4 fix.
  const focusedStages: readonly RepresentationInput[] = [
    {}, withFiles(), withMenu(withFiles(), "notes", "Rename"), withSelection(withMenu(withFiles(), "notes", "Rename"))
  ];
  let fi = 0;
  const focusedRun = runIncremental(renameModel, { entry: "urn:e:app", session: appSession }, renameSelections, () => ({
    representation: focusedStages[++fi]!
  }), {
    initial: {},
    name: authority.scenario,
    provenance,
    subjectComposite: "urn:s:frame",
    context: conditionContextFor(step),
    requirements: stepRequirements(renameModel, step, authority.members),
    makeKernel: (input) => instrumentKernel(renameModel, input).view
  });
  assert.equal(focusedRun.outcome.kind, "fulfilled");
  assert.deepEqual(focusedRun.moves.map((m) => m.candidate.edge), ["urn:t:select", "urn:t:open-options", "urn:t:rename", "urn:t:submit"]);
  const focusedReplay = replay(renameModel, { name: "intent" }, [focusedRun.proposal], instrumentKernel(renameModel, focusedStages[3]!).kernel, authority);
  assert.deepEqual(focusedReplay.moves.map((m) => m.edge), ["urn:t:select", "urn:t:open-options", "urn:t:rename", "urn:t:submit"]);
});

test("I2: files-menu works end-to-end with real production integrate() and matches acquire() history & digest", async () => {
  const menuModel = buildUjgModel(await loadUjgDocumentGraph(pathToFileURL(filesMenu)));
  const authority = scenarioAuthority(menuModel, "urn:scenario:rename", undefined, scenarioMemberOptions(menuModel, { members: renameMembers }));
  const step = authority.steps[0]!;
  const provenance = stepProvenance(step);
  const readingOrder = ["urn:t:option-border"];

  const b1Kernels: InstrumentedKernel[] = [];
  const ran = runIncremental(menuModel, { entry: "urn:e:app", session: appSession }, renameSelections, (frontier, previous) => {
    const key = frontier.kind === "selection" ? frontier.selector : frontier.collection;
    const integrated = integrate(menuModel, { session: appSession, ...frontier }, filesMenuPage[key]!, previous, readingOrder);
    return { representation: integrated.representation as RepresentationInput, integrateCalls: 1 };
  }, {
    initial: {},
    name: authority.scenario,
    provenance,
    subjectComposite: "urn:s:frame",
    context: conditionContextFor(step),
    requirements: stepRequirements(menuModel, step, authority.members),
    makeKernel: (input) => {
      const k = instrumentKernel(menuModel, input);
      b1Kernels.push(k);
      return k.view;
    }
  });

  assert.equal(ran.outcome.kind, "fulfilled", ran.refinementFailure);
  assert.equal(ran.initialOpenCalls, 1);
  assert.equal(ran.refinements.length, 3);
  assert.deepEqual(ran.refinements.map((r) => r.frontier.kind), ["entering", "arrival", "selection"]);
  assert.deepEqual(ran.moves.map((m) => m.candidate.edge), expectedRenameEdges);
  assert.equal(ran.moves[0]!.candidate.targetMember?.key, "urn:locator:notes-file");
  assert.equal(ran.moves[4]!.candidate.toEntry, "urn:e:rename");

  const kFinal = instrumentKernel(menuModel, ran.representation);
  const finalReplay = replay(menuModel, { name: "intent" }, [ran.proposal], kFinal.kernel, authority);

  // Compare against baseline `acquire()` (real plugin `resolvePath` + `integrate`) and raw staged resolver.
  const acquired = await acquireFilesMenu();
  assert.deepEqual(acquired.map((s) => s.path.frontier && askedOf(s.path.frontier)), ["urn:collection:files", "urn:collection:options", "urn:selector:rename", undefined]);
  assert.deepEqual(ran.representation, acquired.at(-1)!.representation);
  const baseStages = acquired.map((s) => (s.representation ?? {}) as RepresentationInput);
  const base = measureBaselineStages(menuModel, authority, baseStages);
  assert.deepEqual(finalReplay.history, base.lastResult.history);
  assert.equal(digestOf(finalReplay.history), digestOf(base.lastResult.history));
  assert.equal(digestOf(finalReplay.history), acquired.at(-1)!.path.source?.references?.resolution);

  const b4 = runStageOracle(menuModel, ran.refinements, { history: finalReplay.history }, appSession, authority, true);
  const b1 = sumKernels(b1Kernels);
  const b2 = sumValidation(ran.refinements, 1);
  assert.equal(b2.integrateCalls, 3);
  assertSane(b1.distinctConfigs, "I2.b1.distinctConfigs");

  const perStageI2 = ran.refinements.map((rec) => {
    const k = instrumentKernel(menuModel, rec.previousInput);
    replay(menuModel, { name: "intent" }, [{ name: authority.scenario, steps: rec.stepsBefore, frontier: { session: appSession, ...rec.frontier } }], k.kernel, authority);
    return k;
  });
  const perStageReplayI2 = sumKernels([...perStageI2, kFinal]);
  assert.equal(perStageReplayI2.takeCalls, base.replay.takeCalls);

  bucketRows.push({
    caseId: "I2 (files-menu + integrate)",
    baseline: { stages: base.stages, resolve: base.resolve, replay: base.replay, schedNonEmpty: base.schedNonEmpty, conflictChecks: base.conflictChecks, noContinuationCalls: base.noContinuationCalls, integrateCalls: 3, repChecksRaw: base.stages + 3, repChecksResolveEdAcquisition: base.stages + 3 + 3 },
    bucket1_incrementalResolve: { ...b1, kernelCreations: ran.kernelCreations, committedMoves: ran.moves.length },
    bucket2_incrementalValidation: { ...b2, repChecksIncludingIntegrate: b2.representationChecks + b2.integrateCalls },
    bucket3_finalReplay: sumKernels([kFinal]),
    bucket3_ifPerStageReplay: { ...perStageReplayI2, noContinuationCalls: ran.refinements.length },
    bucket4_testOnlyOracle: b4
  });
});

test("I3: concrete-files exercises objective frontier and nested composite arrival -> arrival without acquiring unvisited sibling rows", async () => {
  const filesModel = buildUjgModel(await loadUjgDocumentGraph(concreteFiles));
  const authority = scenarioAuthority(filesModel, undefined, undefined, scenarioMemberOptions(filesModel, memberOptions));
  const step = authority.steps[0]!;
  const provenance = stepProvenance(step);
  const selections: readonly Selection[] = [
    { kind: "member" },
    { kind: "member" },
    { kind: "action", match: { command: "urn:c:edit" } },
    { kind: "action", match: { command: "urn:c:submit" } }
  ];
  const full = fileRepresentation();

  // (a) Starting from `{ structure }` (no recognition): hits `objective` on `files`, then navigates `a -> b`, then `objective` on `options(b)`.
  const objRun = runIncremental(filesModel, { entry: "urn:e:app", session: appSession }, selections, (frontier, previous) => {
    assert.equal(frontier.kind, "objective");
    const addedRec = full.recognition!.find((r) => r.collection === frontier.collection && JSON.stringify(r.scope) === JSON.stringify(frontier.scope))!;
    return { representation: { structure: previous.structure, recognition: [...previous.recognition ?? [], addedRec] } };
  }, {
    initial: { structure: full.structure },
    name: authority.scenario,
    provenance,
    subjectComposite: "urn:s:frame",
    context: conditionContextFor(step),
    requirements: stepRequirements(filesModel, step, authority.members),
    makeKernel: (input) => instrumentKernel(filesModel, input).view
  });
  assert.equal(objRun.outcome.kind, "fulfilled");
  assert.deepEqual(objRun.refinements.map((r) => [r.frontier.kind, r.frontier.kind === "objective" && r.frontier.collection]), [
    ["objective", "urn:collection:files"],
    ["objective", "urn:collection:options"]
  ]);
  for (const rec of objRun.refinements) {
    assert.equal(rec.bound, undefined);
    assert.deepEqual(snapshotConfiguration(rec.before), snapshotConfiguration(rec.after));
  }
  const objReplay = replay(filesModel, { name: "intent" }, [objRun.proposal], instrumentKernel(filesModel, objRun.representation).kernel, authority);
  assert.deepEqual(objReplay.moves.map((m) => m.edge), ["urn:t:row-border", "urn:t:option-border", "urn:t:edit", "urn:t:submit"]);
  // Neither `options(a)` nor `options(c)` recognition was ever supplied.
  assert.equal(objRun.representation.recognition!.length, 2);

  // (b) Starting from `{}`: hits outermost composite `arrival(files)`, binds `a`, moves `a -> b` without acquiring `options(a)` or `options(c)`,
  // then hits `arrival(options(b))`, moves `delete -> rename`, hits `selection(edit)`, and completes.
  const files = ["a", "b", "c"].map(fileMember);
  const bOptions = ["delete", "rename"].map((k) => optionMember("b", k));
  const filesRec = full.recognition!.find((r) => r.collection === "urn:collection:files")!;
  const bOptionsRec = full.recognition!.find((r) => r.collection === "urn:collection:options" && JSON.stringify(r.scope) === JSON.stringify(optionsScope("b")))!;
  const nestedStages: readonly RepresentationInput[] = [
    {},
    {
      structure: {
        members: files,
        movements: borders("urn:s:row", files, "urn:t:row-border"),
        arrivals: [{ entry: "urn:e:files", scope: filesScope, members: [fileMember("a")] }]
      },
      recognition: [filesRec]
    },
    {
      structure: {
        members: [...files, ...bOptions],
        movements: [...borders("urn:s:row", files, "urn:t:row-border"), ...borders("urn:s:option", bOptions, "urn:t:option-border")],
        arrivals: [
          { entry: "urn:e:files", scope: filesScope, members: [fileMember("a")] },
          { entry: "urn:e:options", scope: optionsScope("b"), members: [optionMember("b", "delete")] }
        ]
      },
      recognition: [filesRec, bOptionsRec]
    },
    {
      structure: {
        members: [...files, ...bOptions],
        movements: [...borders("urn:s:row", files, "urn:t:row-border"), ...borders("urn:s:option", bOptions, "urn:t:option-border")],
        arrivals: [
          { entry: "urn:e:files", scope: filesScope, members: [fileMember("a")] },
          { entry: "urn:e:options", scope: optionsScope("b"), members: [optionMember("b", "delete")] }
        ],
        selections: [{ source: { scope: optionsScope("b"), vertex: "urn:s:option", member: "rename" }, selector: "urn:selector:edit", entries: ["urn:e:edit-b"] }]
      },
      recognition: [filesRec, bOptionsRec]
    }
  ];
  let ni = 0;
  const nested = runIncremental(filesModel, { entry: "urn:e:app", session: appSession }, selections, () => ({
    representation: nestedStages[++ni]!
  }), {
    initial: {},
    name: authority.scenario,
    provenance,
    subjectComposite: "urn:s:frame",
    context: conditionContextFor(step),
    requirements: stepRequirements(filesModel, step, authority.members),
    makeKernel: (input) => instrumentKernel(filesModel, input).view
  });

  assert.equal(nested.outcome.kind, "fulfilled");
  assert.deepEqual(nested.refinements.map((r) => [r.frontier.kind, r.frontier.kind === "selection" ? r.frontier.selector : r.frontier.collection]), [
    ["arrival", "urn:collection:files"],
    ["arrival", "urn:collection:options"],
    ["selection", "urn:selector:edit"]
  ]);
  // After binding outer `files` to `a`, the nested `urn:j:options` stay immediately sees `files(a)` in its `scopeOf`.
  const innerAfterOuter = journeyIn(nested.refinements[0]!.after, "urn:j:options");
  assert.deepEqual(scopeOf(nested.refinements[0]!.after, innerAfterOuter), optionsScope("a"));
  assert.equal(innerAfterOuter.member, undefined);
  assert.deepEqual(nested.moves.map((m) => m.candidate.edge), ["urn:t:row-border", "urn:t:option-border", "urn:t:edit", "urn:t:submit"]);

  // Final replay succeeds without `options(a)` or `options(c)` and records `member: undefined` on the initial `open()` observation of `options(a)`.
  const nestedReplay = replay(filesModel, { name: "intent" }, [nested.proposal], instrumentKernel(filesModel, nestedStages[3]!).kernel, authority);
  assert.deepEqual(nestedReplay.moves.map((m) => m.edge), ["urn:t:row-border", "urn:t:option-border", "urn:t:edit", "urn:t:submit"]);
  const firstObs = nestedReplay.history[0]!;
  assert.equal(firstObs.instruction.kind, "state");
  assert.equal(firstObs.instruction.vertex, "urn:s:option");
  assert.equal(firstObs.instruction.member, undefined);

  // Stage-by-stage oracle confirms Configuration parity and `noContinuation` across all 3 refinements + final.
  runStageOracle(filesModel, nested.refinements, { history: nestedReplay.history }, appSession, authority, true);

  // Contrast with Stage 0 replay and baseline `scenarioResolver`:
  // 1) `open()` immediately observes `urn:s:option` with `member: undefined` at Stage 0 (`replay.ts:352`).
  const stage0Replay = replay(filesModel, { name: "intent" }, [{
    name: authority.scenario, steps: nested.refinements[0]!.stepsBefore, frontier: { session: appSession, ...nested.refinements[0]!.frontier }
  }], instrumentKernel(filesModel, {}).kernel, authority);
  assert.equal(stage0Replay.history.length, 1);
  assert.equal(stage0Replay.history[0]!.instruction.kind, "state");
  assert.equal(stage0Replay.history[0]!.instruction.member, undefined);
  // 2) Baseline `scenarioResolver` at `nestedStages[1]` halts asking for `options(a)` before moving `a -> b`.
  const [baseAtStage1] = scenarioResolver({}, authority).resolve({ model: filesModel, kernel: instrumentKernel(filesModel, nestedStages[1]!).view });
  assert.equal(baseAtStage1!.frontier?.kind, "arrival");
  assert.equal(baseAtStage1!.frontier.collection, "urn:collection:options");
  assert.deepEqual(baseAtStage1!.frontier.scope, optionsScope("a"));
});

test("I4: stale kernel — sealing a fresh Configuration without recreating createKernel() leaves recognition stale", async () => {
  const filesModel = buildUjgModel(await loadUjgDocumentGraph(concreteFiles));
  const authority = scenarioAuthority(filesModel, undefined, undefined, scenarioMemberOptions(filesModel, memberOptions));
  const step = authority.steps[0]!;
  const requirements = stepRequirements(filesModel, step, authority.members);
  const full = fileRepresentation();

  // Open kernel with structure only (no recognition).
  const stale = instrumentKernel(filesModel, { structure: full.structure });
  const c0 = stale.kernel.open({ entry: "urn:e:app" });
  const before = resolve(filesModel, c0, { kind: "member" }, { kernel: stale.view, requirements });
  assert.equal(before.kind, "missing");
  assert.equal(before.frontier.kind, "objective");

  // Manually seal a brand-new Configuration referencing updated `structure`, keeping the OLD kernel.
  const freshKernel = instrumentKernel(filesModel, full);
  const updatedCfg = sealed({
    journeys: new Map(c0.journeys),
    composites: new Map(c0.composites),
    next: c0.next,
    structure: freshKernel.kernel.representation.structure
  });
  const withStaleKernel = resolve(filesModel, updatedCfg, { kind: "member" }, { kernel: stale.view, requirements });
  assert.equal(withStaleKernel.kind, "missing");
  assert.equal(withStaleKernel.frontier.kind, "objective");
  assert.equal(stale.kernel.representation.recognition.length, 0);

  // Pairing the exact same refined Configuration with the fresh kernel resolves the move immediately.
  const withFreshKernel = resolve(filesModel, updatedCfg, { kind: "member" }, { kernel: freshKernel.view, requirements });
  assert.equal(withFreshKernel.kind, "progressed");
  assert.equal(withFreshKernel.candidate.edge, "urn:t:row-border");
});

test("I5: unrelated unresolved sibling arrival does not block intentional continuation; replay rejects only intermediate frontier", async () => {
  // (a) Plain move in sibling A alongside unidentified sibling B: 0 refinements, final replay passes.
  const plain = await siblingUnidentifiedArrivalModel();
  const plainRun = runIncremental(plain, { entry: "urn:e:app", session: tester }, [
    { kind: "action", match: { command: "urn:c:a1" } }
  ], () => { throw new Error("should not acquire"); }, {
    makeKernel: (input) => instrumentKernel(plain, input).view
  });
  assert.equal(plainRun.outcome.kind, "fulfilled");
  assert.equal(plainRun.refinements.length, 0);
  const plainReplay = replay(plain, { name: "intent" }, [plainRun.proposal], instrumentKernel(plain).kernel);
  assert.deepEqual(plainReplay.moves.map((m) => m.edge), ["urn:t:a1"]);

  // (b) Sibling A hits `entering` on `collection:a` while sibling B starts unidentified at `collection:b`.
  const both = await siblingArrivalAndEnteringModel();
  const aScope: ConcreteScope = [{ journey: "urn:j:app" }, { journey: "urn:j:a", via: "urn:s:page" }];
  const a1 = { collection: "urn:collection:a", scope: aScope, key: "a1" };
  const a2 = { collection: "urn:collection:a", scope: aScope, key: "a2" };
  const bothRun = runIncremental(both, { entry: "urn:e:app", session: tester }, [
    { kind: "action", match: { command: "urn:c:enter-a" } }
  ], (frontier) => {
    assert.equal(frontier.kind, "entering");
    assert.equal(frontier.collection, "urn:collection:a");
    return {
      representation: {
        structure: { movements: [{ source: { scope: aScope, vertex: "urn:s:a0" }, transition: "urn:t:enter-a", destinations: [a1, a2] }] },
        recognition: [{ collection: "urn:collection:a", scope: aScope, complete: true, members: [
          { key: "a1", matches: { "urn:locator:a-target": false } },
          { key: "a2", matches: { "urn:locator:a-target": true } }
        ] }]
      }
    };
  }, {
    requirements: [{ id: "req-a", collection: "urn:collection:a", locators: ["urn:locator:a-target"] }],
    makeKernel: (input) => instrumentKernel(both, input).view
  });
  assert.equal(bothRun.outcome.kind, "fulfilled");
  assert.equal(bothRun.refinements.length, 1);
  assert.equal(bothRun.moves[0]!.candidate.targetMember?.key, "a2");
  // Final replay passes without acquiring `urn:collection:b`; `item-b` stays observed with `member: undefined`.
  const bothFinal = replay(both, { name: "intent" }, [bothRun.proposal], instrumentKernel(both, bothRun.representation).kernel);
  assert.deepEqual(bothFinal.moves.map((m) => m.edge), ["urn:t:enter-a"]);
  const obsB = bothFinal.history.find((h) => h.instruction.kind === "state" && h.instruction.vertex === "urn:s:item-b");
  assert.ok(obsB && obsB.instruction.kind === "state" && obsB.instruction.member === undefined);
  // Oracle Configuration parity holds (skipping intermediate replay because `assertFrontier` enforces global arrival order).
  runStageOracle(both, bothRun.refinements, { history: bothFinal.history }, tester, undefined, false);
  // Unchanged `replay()` rejects the intermediate `entering` frontier while `urn:collection:b` is unidentified (`replay.ts:560`).
  const rec0 = bothRun.refinements[0]!;
  assert.throws(
    () => replay(both, { name: "intent" }, [{ name: "incremental", steps: rec0.stepsBefore, frontier: { session: tester, ...rec0.frontier } }], instrumentKernel(both).kernel),
    /ends at a entering frontier while arrival information of urn:collection:b .* is missing first/
  );
  // Baseline `walk()` scoped to sibling A also halts immediately on `urn:collection:b`.
  const kb = instrumentKernel(both);
  const bOpen = kb.kernel.open({ entry: "urn:e:app" });
  const walkedA = walk(both, bOpen, journeyIn(bOpen, "urn:j:a").id, instrumentPolicies().policies, undefined, kb.view);
  assert.equal(walkedA.endpoint, "frontier");
  assert.equal(walkedA.moves.length, 0);

  // (c) `rename-files` with an extra unrelated unidentified sibling collection `urn:collection:aside`: `{ kind: "member" }` ignores `aside`.
  const doc = structuredClone(await readFixture(renameFiles));
  const appStates = doc.nodes.find((n) => n.id === "urn:j:app")!.states as Array<Record<string, unknown>>;
  const frame = appStates.find((s) => s.id === "urn:s:frame")!;
  frame.subjourneys = [...(frame.subjourneys as string[]), "urn:j:aside"];
  doc.nodes.push(
    { id: "urn:j:aside", type: "Journey", entries: [{ id: "urn:e:aside", type: "JourneyEntry", state: "urn:s:aside-item" }], states: [{ id: "urn:s:aside-item", type: "State" }] },
    { id: "urn:collection:aside", type: "StateCollection", memberState: "urn:s:aside-item", memberTransitions: [] }
  );
  const withAside = buildUjgModel(await loadUjgDocumentGraph(doc as unknown as UjgDocument));
  const asideAuth = scenarioAuthority(withAside, undefined, undefined, scenarioMemberOptions(withAside, { members: renameMembers }));
  const asideStep = asideAuth.steps[0]!;
  const stages: readonly RepresentationInput[] = [{}, withFiles(), withMenu(withFiles()), withSelection(withMenu(withFiles()))];
  let si = 0;
  const asideRun = runIncremental(withAside, { entry: "urn:e:app", session: appSession }, renameSelections, (frontier) => {
    assert.notEqual(frontier.kind === "selection" ? frontier.selector : frontier.collection, "urn:collection:aside");
    return { representation: stages[++si]! };
  }, {
    initial: {},
    name: asideAuth.scenario,
    provenance: stepProvenance(asideStep),
    subjectComposite: "urn:s:frame",
    context: conditionContextFor(asideStep),
    requirements: stepRequirements(withAside, asideStep, asideAuth.members),
    makeKernel: (input) => instrumentKernel(withAside, input).view
  });
  assert.equal(asideRun.outcome.kind, "fulfilled");
  assert.deepEqual(asideRun.refinements.map((r) => r.frontier.kind), ["entering", "arrival", "selection"]);
  assert.deepEqual(replay(withAside, { name: "intent" }, [asideRun.proposal], instrumentKernel(withAside, stages[3]!).kernel, asideAuth).moves.map((m) => m.edge), expectedRenameEdges);

  // (d) Unselected unresolved `selection` (`urn:t:preview` in `renameFilesExtended`) forces no acquisition in `runIncremental` or `replay()`.
  const ext = await buildRenameFilesExtended();
  const extAuth = scenarioAuthority(ext, undefined, undefined, scenarioMemberOptions(ext, { members: renameMembers }));
  const extStep = extAuth.steps[0]!;
  let ei = 0;
  const extRun = runIncremental(ext, { entry: "urn:e:app", session: appSession }, renameSelections, (frontier) => {
    assert.notEqual(frontier.kind === "selection" ? frontier.selector : frontier.collection, "urn:selector:preview");
    return { representation: stages[++ei]! };
  }, {
    initial: {},
    name: extAuth.scenario,
    provenance: stepProvenance(extStep),
    subjectComposite: "urn:s:frame",
    context: conditionContextFor(extStep),
    requirements: stepRequirements(ext, extStep, extAuth.members),
    makeKernel: (input) => instrumentKernel(ext, input).view
  });
  assert.equal(extRun.outcome.kind, "fulfilled");
  assert.equal(extRun.refinements.length, 3);
  assert.deepEqual(replay(ext, { name: "intent" }, [extRun.proposal], instrumentKernel(ext, stages[3]!).kernel, extAuth).moves.map((m) => m.edge), expectedRenameEdges);
});

test("I6: active invocation and suspended caller stay identity are preserved across refinement", async () => {
  const model = await invokedFrontierModel();
  // `scopeOf` (`graph/position.ts:43-45`) uses `ancestry`, so an invoked Journey's ConcreteScope includes its caller + invoking edge.
  const pickerScope: ConcreteScope = [{ journey: "urn:j:host" }, { journey: "urn:j:picker", via: "urn:inv:pick" }];
  const c1 = { collection: "urn:collection:choices", scope: pickerScope, key: "choice-1" };
  const ran = runIncremental(model, { entry: "urn:e:host", session: tester }, [
    { kind: "action", match: { command: "urn:c:pick" } },
    { kind: "action", match: { command: "urn:c:choose" } },
    { kind: "action", match: { command: "urn:c:confirm" } }
  ], (frontier) => {
    assert.equal(frontier.kind, "entering");
    assert.equal(frontier.collection, "urn:collection:choices");
    return {
      representation: {
        structure: { movements: [{ source: { scope: pickerScope, vertex: "urn:s:picker-list" }, transition: "urn:t:choose", destinations: [c1] }] }
      }
    };
  }, {
    makeKernel: (input) => instrumentKernel(model, input).view
  });
  assert.equal(ran.outcome.kind, "fulfilled", ran.refinementFailure);
  assert.equal(ran.refinements.length, 1);
  const rec = ran.refinements[0]!;
  const pickerBefore = journeyIn(rec.before, "urn:j:picker");
  const pickerAfter = journeyIn(rec.after, "urn:j:picker");
  assert.deepEqual(pickerAfter.invokedFrom, pickerBefore.invokedFrom);
  const srcBefore = invokingSource(rec.before, pickerBefore)!;
  const srcAfter = invokingSource(rec.after, pickerAfter)!;
  assert.equal(srcAfter.id, srcBefore.id);
  assert.equal(srcAfter.vertexOccurrence, srcBefore.vertexOccurrence);

  const replayed = replay(model, { name: "intent" }, [ran.proposal], instrumentKernel(model, ran.representation).kernel);
  assert.deepEqual(replayed.moves.map((m) => m.edge), ["urn:inv:pick", "urn:t:choose", "urn:t:confirm"]);
  assert.equal(replayed.moves[2]!.invocationReturn?.source, srcBefore.vertexOccurrence);
  assert.equal(replayed.moves[2]!.invocationReturn?.sourceCurrent, true);
  runStageOracle(model, ran.refinements, { history: replayed.history }, tester, undefined, true);
});

test("I7: contract limitation — memberTransition at an unidentified stay returns unresolvable, not a structured arrival Unknown", () => {
  const k = instrumentKernel(renameModel, withFiles());
  const c0 = k.kernel.open({ entry: "urn:e:app" });
  const authority = scenarioAuthority(renameModel, undefined, undefined, scenarioMemberOptions(renameModel, { members: renameMembers }));
  const step = authority.steps[0]!;
  const requirements = stepRequirements(renameModel, step, authority.members);
  const context = conditionContextFor(step);
  const s1 = resolve(renameModel, c0, { kind: "action", match: { command: "urn:c:select" } }, { kernel: k.view, context, requirements });
  assert.equal(s1.kind, "progressed");
  const s2 = resolve(renameModel, s1.after, { kind: "action", match: { command: "urn:c:open-options" } }, { kernel: k.view, context, requirements });
  assert.equal(s2.kind, "progressed");
  // `urn:j:options` is now active at `urn:s:option` with `member === undefined`.
  assert.equal(journeyIn(s2.after, "urn:j:options").member, undefined);
  const direct = resolve(renameModel, s2.after, { kind: "action", match: { transition: "urn:t:option-border", direction: "forward" } }, { kernel: k.view, context, requirements });
  assert.equal(direct.kind, "invalid");
  assert.equal(direct.code, "unresolvable");
  assert.match(direct.reason, /Source member of urn:collection:options is unknown/);
});

test("I8: non-monotonic, contradictory, non-progressing, ambiguous, unsolicited and tampered refinements are rejected", async () => {
  const makeRenameKernel = (input: RepresentationInput) => instrumentKernel(renameModel, input).view;
  const authority = scenarioAuthority(renameModel, undefined, undefined, scenarioMemberOptions(renameModel, { members: renameMembers }));
  const step = authority.steps[0]!;
  const requirements = stepRequirements(renameModel, step, authority.members);
  const context = conditionContextFor(step);

  // Reach Stage 1 (`arrival` on `options`) and Stage 2 (`selection` on `rename`).
  const k0 = makeRenameKernel({});
  const c0 = k0.open({ entry: "urn:e:app" });
  const f0 = resolve(renameModel, c0, renameSelections[0]!, { kernel: k0, context, requirements });
  assert.equal(f0.kind === "missing" && f0.frontier.kind === "entering", true);
  const enteringFrontier = (f0 as Extract<typeof f0, { kind: "missing" }>).frontier;

  // No progress / empty destinations at `entering`.
  assert.equal(refineConfiguration(renameModel, { configuration: c0, representation: {}, kernel: k0 }, enteringFrontier, {}, makeRenameKernel).ok, false);
  const emptyEnter = refineConfiguration(renameModel, { configuration: c0, representation: {}, kernel: k0 }, enteringFrontier, {
    structure: { movements: [{ source: { scope: filesScope, vertex: "urn:s:list" }, transition: "urn:t:select", destinations: [] }] }
  }, makeRenameKernel);
  assert.equal(emptyEnter.ok, false);
  if (!emptyEnter.ok) assert.match(emptyEnter.reason, /empty destinations/);

  // Advance to `arrival` frontier.
  const r1 = refineConfiguration(renameModel, { configuration: c0, representation: {}, kernel: k0 }, enteringFrontier, withFiles(), makeRenameKernel);
  assert.equal(r1.ok, true);
  if (!r1.ok) return;
  const p1 = resolve(renameModel, r1.state.configuration, renameSelections[0]!, { kernel: r1.state.kernel, context, requirements });
  assert.equal(p1.kind, "progressed");
  const p2 = resolve(renameModel, p1.after, renameSelections[1]!, { kernel: r1.state.kernel, context, requirements });
  assert.equal(p2.kind, "progressed");
  const atArrival = { ...r1.state, configuration: p2.after };
  const f1 = resolve(renameModel, atArrival.configuration, renameSelections[2]!, { kernel: atArrival.kernel, context, requirements });
  assert.equal(f1.kind === "missing" && f1.frontier.kind === "arrival", true);
  const arrivalFrontier = (f1 as Extract<typeof f1, { kind: "missing" }>).frontier;

  // Dropped established movement entry.
  const droppedMove = refineConfiguration(renameModel, atArrival, arrivalFrontier, {
    structure: { arrivals: withMenu(withFiles()).structure!.arrivals },
    recognition: withMenu(withFiles()).recognition
  }, makeRenameKernel);
  assert.equal(droppedMove.ok, false);
  if (!droppedMove.ok) assert.match(droppedMove.reason, /dropped or altered an established structure\.movements/);

  // Rewritten recognition entry (flipping `notes` match to false).
  const rewrittenRec = refineConfiguration(renameModel, atArrival, arrivalFrontier, {
    structure: withMenu(withFiles()).structure,
    recognition: withMenu(withFiles()).recognition!.map((r) => r.collection === "urn:collection:files"
      ? { ...r, members: r.members.map((m) => ({ ...m, matches: { "urn:locator:notes-file": false } })) } : r)
  }, makeRenameKernel);
  assert.equal(rewrittenRec.ok, false);
  if (!rewrittenRec.ok) assert.match(rewrittenRec.reason, /dropped or altered an established recognition/);

  // Representation disagreement (complete recognition omits expected member `Open`).
  const menu = withMenu(withFiles());
  const disagree = refineConfiguration(renameModel, atArrival, arrivalFrontier, {
    structure: menu.structure,
    recognition: menu.recognition!.map((r) => r.collection === "urn:collection:options"
      ? { ...r, members: r.members.filter((m) => m.key !== "Open") } : r)
  }, makeRenameKernel);
  assert.equal(disagree.ok, false);
  if (!disagree.ok) assert.match(disagree.reason, /disagreement/i);

  // No progress / empty / ambiguous (2 members) at `arrival`.
  assert.equal(refineConfiguration(renameModel, atArrival, arrivalFrontier, withFiles(), makeRenameKernel).ok, false);
  const emptyArr = refineConfiguration(renameModel, atArrival, arrivalFrontier, {
    structure: { ...withFiles().structure, arrivals: [{ entry: "urn:e:options", scope: renameOptionsScope("notes"), members: [] }] },
    recognition: withFiles().recognition
  }, makeRenameKernel);
  assert.equal(emptyArr.ok, false);
  if (!emptyArr.ok) assert.match(emptyArr.reason, /arrival is empty/);
  const ambigArr = refineConfiguration(renameModel, atArrival, arrivalFrontier, {
    structure: { ...withFiles().structure, arrivals: [{ entry: "urn:e:options", scope: renameOptionsScope("notes"), members: [renameOption("notes", "Open"), renameOption("notes", "Share")] }] },
    recognition: withFiles().recognition
  }, makeRenameKernel);
  assert.equal(ambigArr.ok, false);
  if (!ambigArr.ok) assert.match(ambigArr.reason, /Ambiguous arrival/);

  // Advance to `selection` frontier using `focused = "Rename"`.
  const r2 = refineConfiguration(renameModel, atArrival, arrivalFrontier, withMenu(withFiles(), "notes", "Rename"), makeRenameKernel);
  assert.equal(r2.ok, true);
  if (!r2.ok) return;
  const f2 = resolve(renameModel, r2.state.configuration, renameSelections[3]!, { kernel: r2.state.kernel, context, requirements });
  assert.equal(f2.kind === "missing" && f2.frontier.kind === "selection", true);
  const selFrontier = (f2 as Extract<typeof f2, { kind: "missing" }>).frontier;

  // No progress / 0 / 2 / disallowed EntrySelector entries.
  const baseSel = r2.state.representation;
  assert.equal(refineConfiguration(renameModel, r2.state, selFrontier, baseSel, makeRenameKernel).ok, false);
  const selWith = (entries: readonly string[]): RepresentationInput => ({
    ...baseSel,
    structure: { ...baseSel.structure, selections: [{ source: { scope: renameOptionsScope("notes"), vertex: "urn:s:option", member: "Rename" }, selector: "urn:selector:rename", entries }] }
  });
  assert.equal(refineConfiguration(renameModel, r2.state, selFrontier, selWith([]), makeRenameKernel).ok, false);
  assert.equal(refineConfiguration(renameModel, r2.state, selFrontier, selWith(["urn:e:rename-a", "urn:e:rename-b"]), makeRenameKernel).ok, false);
  const disallowed = refineConfiguration(renameModel, r2.state, selFrontier, selWith(["urn:e:app"]), makeRenameKernel);
  assert.equal(disallowed.ok, false);
  if (!disallowed.ok) assert.match(disallowed.reason, /cannot select urn:e:app/);

  // No progress at `objective`.
  const kNoRec = makeRenameKernel({ structure: withFiles().structure });
  const cNoRec = kNoRec.open({ entry: "urn:e:app" });
  const fObj = resolve(renameModel, cNoRec, renameSelections[0]!, { kernel: kNoRec, context, requirements });
  assert.equal(fObj.kind === "missing" && fObj.frontier.kind === "objective", true);
  assert.equal(refineConfiguration(renameModel, { configuration: cNoRec, representation: { structure: withFiles().structure }, kernel: kNoRec }, (fObj as Extract<typeof fObj, { kind: "missing" }>).frontier, { structure: withFiles().structure }, makeRenameKernel).ok, false);

  // Unsolicited `arrival` for a different currently unidentified stay (`urn:collection:b` while acquiring `entering` for `urn:collection:a`).
  const both = await siblingArrivalAndEnteringModel();
  const makeBoth = (input: RepresentationInput) => instrumentKernel(both, input).view;
  const kb0 = makeBoth({});
  const cb0 = kb0.open({ entry: "urn:e:app" });
  const fb = resolve(both, cb0, { kind: "action", match: { command: "urn:c:enter-a" } }, { kernel: kb0 });
  assert.equal(fb.kind === "missing" && fb.frontier.kind === "entering", true);
  const aScope: ConcreteScope = [{ journey: "urn:j:app" }, { journey: "urn:j:a", via: "urn:s:page" }];
  const bScope: ConcreteScope = [{ journey: "urn:j:app" }, { journey: "urn:j:b", via: "urn:s:page" }];
  const unsolicited = refineConfiguration(both, { configuration: cb0, representation: {}, kernel: kb0 }, (fb as Extract<typeof fb, { kind: "missing" }>).frontier, {
    structure: {
      movements: [{ source: { scope: aScope, vertex: "urn:s:a0" }, transition: "urn:t:enter-a", destinations: [{ collection: "urn:collection:a", scope: aScope, key: "a1" }] }],
      arrivals: [{ entry: "urn:e:b", scope: bScope, members: [{ collection: "urn:collection:b", scope: bScope, key: "b1" }] }]
    }
  }, makeBoth);
  assert.equal(unsolicited.ok, false);
  if (!unsolicited.ok) assert.match(unsolicited.reason, /Unsolicited arrival/);

  // Already-bound descendant under an unidentified `arrival` stay (`concrete-files`).
  const filesModel = buildUjgModel(await loadUjgDocumentGraph(concreteFiles));
  const kf0 = instrumentKernel(filesModel, {});
  const cf0 = kf0.kernel.open({ entry: "urn:e:app" });
  const inner = journeyIn(cf0, "urn:j:options");
  const corrupted = sealed(withJourney(
    { journeys: new Map(cf0.journeys), composites: new Map(cf0.composites), next: cf0.next, structure: cf0.structure },
    { ...inner, member: { collection: "urn:collection:options", key: "delete" } }
  ));
  const filesArrival = { kind: "arrival" as const, collection: "urn:collection:files", vertex: "urn:s:row", scope: filesScope, entry: "urn:e:files", locators: [] };
  const badDesc = refineConfiguration(filesModel, { configuration: corrupted, representation: {}, kernel: kf0.view }, filesArrival, {
    structure: { arrivals: [{ entry: "urn:e:files", scope: filesScope, members: [fileMember("a")] }] }
  }, (input) => instrumentKernel(filesModel, input).view);
  assert.equal(badDesc.ok, false);
  if (!badDesc.ok) assert.match(badDesc.reason, /Descendant stay .* already holds member/);

  // Direct `verifyRefinedConfiguration` tamper checks: `next`, non-target `member`, `vertexOccurrence`, broken `invokedFrom`.
  const before = atArrival.configuration;
  const copyCfg = (cfg: Configuration): Configuration => ({ journeys: new Map(cfg.journeys), composites: new Map(cfg.composites), next: cfg.next, ...(cfg.structure ? { structure: cfg.structure } : {}) });
  assert.match(verifyRefinedConfiguration(renameModel, before, sealed({ ...copyCfg(before), next: before.next + 1 }), []).error ?? "", /Allocation counter/);
  const filesStay = journeyIn(before, "urn:j:files");
  assert.match(verifyRefinedConfiguration(renameModel, before, sealed(withJourney(copyCfg(before), { ...filesStay, member: { collection: "urn:collection:files", key: "report" } })), []).error ?? "", /Non-target stay/);
  assert.match(verifyRefinedConfiguration(renameModel, before, sealed(withJourney(copyCfg(before), { ...filesStay, vertexOccurrence: "o999" })), []).error ?? "", /identity\/state\/entry\/origin/);

  const invModel = await invokedFrontierModel();
  const ki = instrumentKernel(invModel);
  const ci0 = ki.kernel.open({ entry: "urn:e:host" });
  const pick = resolve(invModel, ci0, { kind: "action", match: { command: "urn:c:pick" } }, { kernel: ki.view });
  assert.equal(pick.kind, "progressed");
  const picker = journeyIn(pick.after, "urn:j:picker");
  const brokenInv = sealed(withJourney(copyCfg(pick.after), { ...picker, invokedFrom: { ...picker.invokedFrom!, source: "o999" } }));
  assert.match(verifyRefinedConfiguration(invModel, pick.after, brokenInv, []).error ?? "", /identity\/state\/entry\/origin/);
  // Also break only the source stay's `vertexOccurrence` while keeping `invokedFrom` — caught on `host` stay.
  const host = journeyIn(pick.after, "urn:j:host");
  assert.match(verifyRefinedConfiguration(invModel, pick.after, sealed(withJourney(copyCfg(pick.after), { ...host, vertexOccurrence: "o999" })), []).error ?? "", /identity\/state\/entry\/origin/);

  // Direct occupied-member absence check against complete recognition.
  const withoutNotesRec = withFiles().recognition!.map((r) => ({ ...r, members: r.members.filter((m) => m.key !== "notes") }));
  assert.match(verifyRefinedConfiguration(renameModel, before, sealed(copyCfg(before)), withoutNotesRec).error ?? "", /absent from complete recognition/);
});

test.after(async () => {
  if (!printMetricsEnabled()) return;
  console.log("\n=== STEP 4 FOUR-BUCKET METRICS (candEvals/lifecycleCalcs are inferred *; eagerApplies are upper-bound <=; all others measured) ===");
  for (const row of bucketRows) console.log(JSON.stringify(row));
  const pkgRoot = fileURLToPath(new URL("../../", import.meta.url));
  const files = [
    "test/spike/resolver.ts",
    "test/spike/continue.ts",
    "test/spike/measure.ts",
    "test/spike/fixtures.ts",
    "src/acquisition.ts",
    "src/representation.ts",
    "src/compile.ts",
    "src/planner/history.ts",
    "src/planner/frontier.ts",
    "src/graph/concrete.ts",
    "src/graph/arrivals.ts"
  ];
  console.log("\n=== STEP 4 LOC BREAKDOWN (raw / code-non-blank-non-comment) ===");
  for (const entry of await countLoc(pkgRoot, files)) console.log(JSON.stringify(entry));
});
