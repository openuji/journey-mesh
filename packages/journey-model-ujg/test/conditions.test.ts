// Stage 7 Scenario-scoped conditional branch resolution, replay authority, coverage,
// conservative footprints, D19 extension boundary, and Stage 6a/6b interaction tests.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { JourneyPlan, JourneyPlanOperation } from "@openuji/journey-execution-model";

import { scenarioAuthority } from "../src/planner/authority.js";
import { candidateRef, type CheckProvider, type PathProposal, type ProposedStep, type ResolveInput, type Resolver, type SessionKey } from "../src/extension.js";
import { compileUjgJourneyPlan, loadUjgDocumentGraph, UjgCompileError, type CompileUjgJourneyPlanOptions, type ConditionAssumptions, type UjgDocument } from "../src/index.js";
import { buildUjgModel } from "../src/model/build.js";
import { expandScenario } from "../src/model/scenario.js";
import { conditionContextFor, evaluateEligibility, normalizeConditionAssumptions } from "../src/planner/conditions.js";
import { scopeLeftBy } from "../src/planner/evidence.js";
import { replay } from "../src/planner/replay.js";
import { occurrenceOnce, type Progression } from "../src/planner/resolvers/scenario/progression.js";
import { walk as walkWith, type WalkPolicies } from "../src/planner/resolvers/scenario/resolve.js";
import { roundRobin } from "../src/planner/resolvers/scenario/scheduling.js";
import { journeyMeshPlugin } from "../src/plugin.js";
import { candidateKey, conditionSetsOf, type Candidate } from "../src/semantics/candidates.js";
import { emptyConfiguration } from "../src/semantics/configuration.js";
import { createKernel, kernelView, permittedMoves } from "../src/semantics/kernel.js";
import { activateRoot } from "../src/semantics/scope.js";
import { resolveMove } from "../src/semantics/walk.js";
import { readUjgText } from "../src/text.js";
import { focusRestoreCheckProvider } from "../../journey-focus/src/provider.js";
import { edgePath, followEdges } from "./support/resolvers.js";

type Json = Record<string, unknown>;
type Document = Json & { nodes: Json[] };

const executable = new URL("./fixtures/ed/executable/", import.meta.url);
const readExecutable = async (name: string) => readUjgText(await readFile(new URL(name, executable), "utf8")) as Document;
const compile = (name: string, options: CompileUjgJourneyPlanOptions = {}) => compileUjgJourneyPlan(new URL(name, executable), options);
const compileDoc = (doc: Document, options: CompileUjgJourneyPlanOptions = {}) => compileUjgJourneyPlan(doc as unknown as UjgDocument, options);
const refs = (op: JourneyPlanOperation) => op.source!.references!;
const movesOf = (plan: JourneyPlan) => plan.operations.filter((op) => op.kind !== "state").map((op) => refs(op).graphNodeId);
const statesOf = (plan: JourneyPlan) => plan.operations.filter((op) => op.kind === "state").map((op) => op.state.id);
const unsupported = (pattern: RegExp) => (error: unknown) =>
  error instanceof UjgCompileError && error.code === "unsupported-feature" && pattern.test(error.message);

const loginBase = "https://example.com/ujg/scenario/login#";
const reuseBase = "https://example.com/ujg/scenario/reuse#";
const multiBase = "https://example.com/ujg/multichild#";

const candidate = (overrides: Partial<Candidate> & Pick<Candidate, "edge">): Candidate => Object.freeze({
  rule: "transition",
  source: "o1",
  sourceVertex: "o2",
  target: "urn:s:next",
  command: "urn:c:go",
  conditionSets: Object.freeze([]),
  required: false,
  supported: true,
  ...overrides
});

// ---------------------------------------------------------------------------
// 1. Executable example-05: native Conditions over shared Command
// ---------------------------------------------------------------------------

test("example-05 compiles both successful and expected-failure login Scenarios over the same Command with authoritative provenance and effects", async () => {
  const success = await compile("example-05.yamlld", { journeyId: `${loginBase}successful-login` });
  const failed = await compile("example-05.yamlld", { journeyId: `${loginBase}failed-login` });

  assert.deepEqual(movesOf(success), [`${loginBase}accept-credentials`]);
  assert.deepEqual(statesOf(success), [`${loginBase}credentials`, `${loginBase}authenticated`]);
  assert.deepEqual(movesOf(failed), [`${loginBase}reject-credentials`]);
  assert.deepEqual(statesOf(failed), [`${loginBase}credentials`, `${loginBase}login-error`]);

  // Same Command surface lowered on both branches.
  const successMove = success.operations[1]!;
  const failedMove = failed.operations[1]!;
  assert.equal(successMove.kind, "transition");
  assert.equal(failedMove.kind, "transition");
  assert.equal(successMove.observation?.surface.id, `${loginBase}submit-credentials-surface`);
  assert.equal(failedMove.observation?.surface.id, `${loginBase}submit-credentials-surface`);

  // Only the selected branch's Effect lowers.
  const withEffects = await readExecutable("example-05.yamlld");
  withEffects["@context"] = [
    ...(withEffects["@context"] as string[]).slice(0, -1),
    "https://ujg.specs.openuji.org/ed/ns/effect.context.jsonld",
    "https://ujg.specs.openuji.org/ed/ns/artifact.context.jsonld",
    (withEffects["@context"] as unknown[]).at(-1)!
  ];
  const loginTransitions = (((withEffects.nodes.find((n) => n.id === "#account")!.states as Json[])[0]!.subjourneys as Json[])[0]!.transitions as Json[]);
  loginTransitions.find((t) => t.id === "#accept-credentials")!.effect = "#session-created";
  loginTransitions.find((t) => t.id === "#reject-credentials")!.effect = "#auth-failure-recorded";
  withEffects.nodes.push(
    { id: "#auth-session", type: "Artifact", label: "Session" },
    { id: "#session-created", type: "Effect", producedResources: ["#auth-session"] },
    { id: "#login-error-audit", type: "Artifact", label: "Audit" },
    { id: "#auth-failure-recorded", type: "Effect", producedResources: ["#login-error-audit"] }
  );
  const effSuccess = await compileDoc(withEffects, { journeyId: `${loginBase}successful-login` });
  const effFailed = await compileDoc(withEffects, { journeyId: `${loginBase}failed-login` });
  assert.equal(effSuccess.operations[1]!.kind, "transition");
  assert.equal(effFailed.operations[1]!.kind, "transition");
  assert.deepEqual(effSuccess.operations[1]!.effects.map((item) => item.id), [`${loginBase}session-created`]);
  assert.deepEqual(effFailed.operations[1]!.effects.map((item) => item.id), [`${loginBase}auth-failure-recorded`]);

  // Guard provenance stamped on move only, never on state observations; conditionPremises omitted without assumptions.
  assert.equal(refs(successMove).guardCondition, `${loginBase}valid-credentials`);
  assert.deepEqual(refs(successMove).conditionSets, [`${loginBase}login-result`]);
  assert.equal(refs(successMove).eligibilityBasis, "intended");
  assert.equal("conditionPremises" in refs(successMove), false);
  for (const stateOp of success.operations.filter((op) => op.kind === "state")) {
    assert.equal("guardCondition" in refs(stateOp), false);
    assert.equal("conditionSets" in refs(stateOp), false);
    assert.equal("eligibilityBasis" in refs(stateOp), false);
  }

  // Excluded alternative recorded without claiming its guard is false, and never listed as notReached.
  const excludedSuccess = success.source!.references!.conditionExcluded as string[];
  assert.equal(excludedSuccess.length, 1);
  assert.match(excludedSuccess[0]!, /#reject-credentials .*set .*#login-result selected .*#accept-credentials \(guard .*#invalid-credentials omitted as alternative\)/);
  assert.deepEqual(success.source!.references!.notReached, []);

  const excludedFailed = failed.source!.references!.conditionExcluded as string[];
  assert.equal(excludedFailed.length, 1);
  assert.match(excludedFailed[0]!, /#accept-credentials .*set .*#login-result selected .*#reject-credentials/);
  assert.deepEqual(failed.source!.references!.notReached, []);
});

// ---------------------------------------------------------------------------
// 2. Reused Scenario with inherited Conditions and distinct Step-path premises
// ---------------------------------------------------------------------------

test("example-04-conditional combines inherited Conditions with distinct exact Step-path premises and never propagates backwards", async () => {
  const shippingPath = [`${reuseBase}shipping-address`, `${reuseBase}enter-address`];
  const billingPath = [`${reuseBase}billing-address`, `${reuseBase}enter-address`];
  const plan = await compile("example-04-conditional.yamlld", {
    journeyId: `${reuseBase}checkout`,
    conditionAssumptions: {
      steps: [
        { stepPath: shippingPath, conditions: { [`${reuseBase}express`]: true } },
        { stepPath: billingPath, conditions: { [`${reuseBase}express`]: false, [`${reuseBase}standard`]: true } }
      ]
    }
  });

  assert.deepEqual(movesOf(plan), [
    `${reuseBase}choose-express`, `${reuseBase}save-express-shipping`, `${reuseBase}to-billing`,
    `${reuseBase}choose-standard`, `${reuseBase}save-standard-billing`, `${reuseBase}to-review`
  ]);
  assert.deepEqual(statesOf(plan), [
    `${reuseBase}address-fields`, `${reuseBase}express-confirm`,
    `${reuseBase}address-fields`, `${reuseBase}standard-confirm`, `${reuseBase}review`
  ]);

  const expressMove = plan.operations.find((op) => refs(op).graphNodeId === `${reuseBase}choose-express`)!;
  const standardMove = plan.operations.find((op) => refs(op).graphNodeId === `${reuseBase}choose-standard`)!;
  assert.deepEqual(refs(expressMove).scenarioPath, shippingPath);
  assert.deepEqual(refs(expressMove).conditionPremises, [`${reuseBase}express=true`]);
  assert.equal(refs(expressMove).eligibilityBasis, "assumed-true");
  assert.deepEqual(refs(standardMove).scenarioPath, billingPath);
  assert.deepEqual(refs(standardMove).conditionPremises, [`${reuseBase}express=false`, `${reuseBase}standard=true`]);
  assert.equal(refs(standardMove).eligibilityBasis, "assumed-true");

  // Reused Step paths keep separate deduplicated conditionExcluded records.
  const excluded = plan.source!.references!.conditionExcluded as string[];
  assert.ok(excluded.some((line) => line.startsWith(`${shippingPath.join(" > ")}:`) && line.includes("#choose-standard")));
  assert.ok(excluded.some((line) => line.startsWith(`${billingPath.join(" > ")}:`) && line.includes("#choose-express")));
  assert.ok(excluded.some((line) => line.startsWith(`${shippingPath.join(" > ")}:`) && line.includes("#save-express-billing")));
  assert.ok(excluded.some((line) => line.startsWith(`${billingPath.join(" > ")}:`) && line.includes("#save-standard-shipping")));

  // Later Step premises do NOT propagate backwards to an earlier Step.
  await assert.rejects(
    compile("example-04-conditional.yamlld", {
      journeyId: `${reuseBase}checkout`,
      conditionAssumptions: { steps: [{ stepPath: billingPath, conditions: { [`${reuseBase}standard`]: true } }] }
    }),
    unsupported(/Unresolved branch .*#choose-express, .*#choose-standard/)
  );
});

// ---------------------------------------------------------------------------
// 3. Pure eligibility classifier matrix & diagnostics
// ---------------------------------------------------------------------------

test("evaluateEligibility classifies sets, outside-set guards, conflicts, multi-set tainting and required sets independently of support", () => {
  // Unique intended + explicit true on same guard is ONE positive premise (basis: intended), never a conflict.
  const a = candidate({ edge: "urn:t:a", guard: "urn:c:a", conditionSets: ["urn:set:1"] });
  const b = candidate({ edge: "urn:t:b", guard: "urn:c:b", conditionSets: ["urn:set:1"] });
  const res1 = evaluateEligibility([a, b], { intended: ["urn:c:a"], assumptions: { "urn:c:a": true } });
  assert.deepEqual(res1.diagnostics, []);
  assert.equal(res1.eligible.length, 1);
  assert.equal(res1.eligible[0]!.candidate.edge, "urn:t:a");
  assert.equal(res1.eligible[0]!.basis, "intended");
  assert.deepEqual(res1.eligible[0]!.resolvedSets, ["urn:set:1"]);
  assert.equal(res1.excluded.length, 1);
  assert.equal(res1.excluded[0]!.kind, "set-alternative");
  assert.equal(res1.excluded[0]!.selectedEdge, "urn:t:a");

  // Unknown sibling is NEVER inferred true by elimination when sibling is explicitly assumed false.
  const resElim = evaluateEligibility([a, b], { intended: [], assumptions: { "urn:c:a": false } });
  assert.deepEqual(resElim.diagnostics, []);
  assert.equal(resElim.eligible.length, 0);
  assert.equal(resElim.excluded.map((item) => item.candidate.edge).join(","), "urn:t:a");
  assert.equal(resElim.excluded[0]!.kind, "assumed-false");
  assert.equal(resElim.unresolved.map((item) => item.candidate.edge).join(","), "urn:t:b");

  // All-false optional set is quiescent; all-false required set produces a diagnostic.
  const allFalseOpt = evaluateEligibility([a, b], { intended: [], assumptions: { "urn:c:a": false, "urn:c:b": false } });
  assert.deepEqual(allFalseOpt.diagnostics, []);
  assert.equal(allFalseOpt.eligible.length, 0);
  assert.equal(allFalseOpt.excluded.length, 2);

  const reqA = candidate({ rule: "exit-continuation", edge: "urn:t:ra", guard: "urn:c:a", conditionSets: ["urn:set:req"], required: true });
  const reqB = candidate({ rule: "exit-continuation", edge: "urn:t:rb", guard: "urn:c:b", conditionSets: ["urn:set:req"], required: true });
  const allFalseReq = evaluateEligibility([reqA, reqB], { intended: [], assumptions: { "urn:c:a": false, "urn:c:b": false } });
  assert.equal(allFalseReq.diagnostics[0]?.kind, "all-false-required-set");

  // Outside a set, positive guard admits the candidate but does NOT exclude unguarded, unknown, or other positive siblings.
  const soloPos = candidate({ edge: "urn:t:pos", guard: "urn:c:pos" });
  const soloUnguarded = candidate({ edge: "urn:t:plain" });
  const soloUnknown = candidate({ edge: "urn:t:unk", guard: "urn:c:unk" });
  const soloPos2 = candidate({ edge: "urn:t:pos2", guard: "urn:c:pos2" });
  const outside = evaluateEligibility([soloPos, soloUnguarded, soloUnknown, soloPos2], {
    intended: ["urn:c:pos"], assumptions: { "urn:c:pos2": true }
  });
  assert.deepEqual(outside.diagnostics, []);
  assert.deepEqual(outside.eligible.map((item) => item.candidate.edge), ["urn:t:pos", "urn:t:plain", "urn:t:pos2"]);
  assert.deepEqual(outside.unresolved.map((item) => item.candidate.edge), ["urn:t:unk"]);
  assert.deepEqual(outside.excluded, []);

  // Conflicts: multiple intended, intended+assumed-true competing, two transitions sharing ONE positive guard, intended+false even if unoffered.
  const multInt = evaluateEligibility([a, b], { intended: ["urn:c:a", "urn:c:b"], assumptions: {} });
  assert.equal(multInt.diagnostics[0]?.kind, "multiple-intended");
  assert.deepEqual(multInt.eligible, []);

  const compPos = evaluateEligibility([a, b], { intended: ["urn:c:a"], assumptions: { "urn:c:b": true } });
  assert.equal(compPos.diagnostics[0]?.kind, "competing-positive");
  assert.deepEqual(compPos.eligible, []);

  const shared1 = candidate({ edge: "urn:t:s1", guard: "urn:c:shared", conditionSets: ["urn:set:shared"] });
  const shared2 = candidate({ edge: "urn:t:s2", guard: "urn:c:shared", conditionSets: ["urn:set:shared"] });
  const sharedConflict = evaluateEligibility([shared1, shared2], { intended: ["urn:c:shared"], assumptions: {} });
  assert.equal(sharedConflict.diagnostics[0]?.kind, "multiple-intended");
  assert.deepEqual(sharedConflict.eligible, []);

  const unofferedConflict = evaluateEligibility([soloUnguarded], { intended: ["urn:c:missing"], assumptions: { "urn:c:missing": false } });
  assert.equal(unofferedConflict.diagnostics[0]?.kind, "intended-false-conflict");

  // Multi-set tainting: t1 positive in S1={t1,t2} and S2={t1,t3} where t3 is also positive -> t1 is conflicted and t2 must NOT be excluded as set-alternative.
  const t1 = candidate({ edge: "urn:t:1", guard: "urn:c:1", conditionSets: ["urn:set:1", "urn:set:2"] });
  const t2 = candidate({ edge: "urn:t:2", guard: "urn:c:2", conditionSets: ["urn:set:1"] });
  const t3 = candidate({ edge: "urn:t:3", guard: "urn:c:3", conditionSets: ["urn:set:2"] });
  const tainted = evaluateEligibility([t1, t2, t3], { intended: ["urn:c:1"], assumptions: { "urn:c:3": true } });
  assert.equal(tainted.diagnostics[0]?.kind, "competing-positive");
  assert.deepEqual(tainted.eligible, []);
  assert.deepEqual(tainted.excluded, []);
  assert.deepEqual(tainted.unresolved.map((item) => item.candidate.edge), ["urn:t:2"]);

  // Classifier is independent of Candidate.supported: unsupported positive member still wins its set and excludes supported alternative.
  const unsupA = candidate({ edge: "urn:t:ua", guard: "urn:c:a", conditionSets: ["urn:set:u"], supported: false, reason: "no command" });
  const supB = candidate({ edge: "urn:t:sb", guard: "urn:c:b", conditionSets: ["urn:set:u"], supported: true });
  const unsupWin = evaluateEligibility([unsupA, supB], { intended: ["urn:c:a"], assumptions: {} });
  assert.deepEqual(unsupWin.eligible.map((item) => item.candidate.edge), ["urn:t:ua"]);
  assert.deepEqual(unsupWin.excluded.map((item) => item.candidate.edge), ["urn:t:sb"]);
});

test("unsupported expected member never falls back to an excluded sibling, and required continuations fail closed on false/unresolved/ambiguous", async () => {
  // Commandless expected transition in example-05 wins set and fails as unsupported rather than falling back to #reject-credentials.
  const doc = await readExecutable("example-05.yamlld");
  const loginJourney = doc.nodes.find((node) => node.id === "#account")!
    .states as Json[];
  const sub = ((loginJourney[0]!.subjourneys as Json[])[0]!.transitions as Json[]);
  delete sub.find((item) => item.id === "#accept-credentials")!.command;
  await assert.rejects(
    compileDoc(doc, { journeyId: `${loginBase}successful-login` }),
    unsupported(/Blocked at .*#login-journey .*: .*#accept-credentials: a movement without a Command/)
  );

  // Required exit continuations: standalone false, unresolved, ambiguous eligible (even when one is unsupported).
  const multi = await readExecutable("conditional-multichild.yamlld");
  const app = multi.nodes.find((node) => node.id === "#app")!;
  // Standalone false required continuation.
  const standalone = structuredClone(multi);
  const standApp = standalone.nodes.find((node) => node.id === "#app")!;
  standApp.transitions = (standApp.transitions as Json[]).filter((item) => item.id === "#cont-ok");
  standalone.nodes = standalone.nodes.filter((node) => node.id !== "#cont-set");
  const standStep = standalone.nodes.find((node) => node.id === "#workspace-step")!;
  standStep.conditions = ["#want-editor", "#save-ok"];
  await assert.rejects(
    compileDoc(standalone, {
      conditionAssumptions: { conditions: { [`${multiBase}auto-save`]: false, [`${multiBase}sync-enabled`]: false, [`${multiBase}route-ok`]: false } }
    }),
    unsupported(/No eligible required exit continuation at .*#app/)
  );
  // Unresolved required continuation.
  await assert.rejects(
    compileDoc(standalone, {
      conditionAssumptions: { conditions: { [`${multiBase}auto-save`]: false, [`${multiBase}sync-enabled`]: false } }
    }),
    unsupported(/Unresolved required transition .*#cont-ok/)
  );
  // Ambiguous eligible required continuations outside a set, checked before support (make #cont-alt command-bearing/unsupported).
  const ambig = structuredClone(multi);
  ambig.nodes = ambig.nodes.filter((node) => node.id !== "#cont-set");
  const ambigApp = ambig.nodes.find((node) => node.id === "#app")!;
  (ambigApp.transitions as Json[]).find((item) => item.id === "#cont-alt")!.command = "#cmd-finish";
  await assert.rejects(
    compileDoc(ambig, {
      conditionAssumptions: {
        conditions: { [`${multiBase}auto-save`]: false, [`${multiBase}sync-enabled`]: false, [`${multiBase}route-alt`]: true }
      }
    }),
    unsupported(/ambiguous eligible required exit continuation: .*#cont-alt, .*#cont-ok/)
  );
  assert.ok(app);
});

// ---------------------------------------------------------------------------
// 4. Assumption validation, deep immutability, and plugin option parsing
// ---------------------------------------------------------------------------

test("assumption normalization rejects invalid shapes, non-booleans, non-absolute/unknown IRIs, prefix paths, conflicts, and deeply freezes outputs", async () => {
  const model = buildUjgModel(await loadUjgDocumentGraph(new URL("example-04-conditional.yamlld", executable)));
  const steps = expandScenario(model, `${reuseBase}checkout`);
  const shippingPath = [`${reuseBase}shipping-address`, `${reuseBase}enter-address`];

  const badInputs: readonly [unknown, RegExp][] = [
    [null, /must be an object/],
    [{}, /must declare conditions or steps/],
    [{ extra: true }, /unknown property extra/],
    [{ conditions: {} }, /must not be empty/],
    [{ conditions: { "#express": true } }, /must be an absolute IRI/],
    [{ conditions: { "https://example.com/has space": true } }, /must be an absolute IRI/],
    [{ conditions: { "https://example.com/unknown#c": true } }, /unknown Condition/],
    [{ conditions: { [`${reuseBase}address-form`]: true } }, /unknown Condition/],
    [{ conditions: { [`${reuseBase}express`]: "true" } }, /strict boolean/],
    [{ conditions: { [`${reuseBase}express`]: 1 } }, /strict boolean/],
    [{ steps: [] }, /must be a nonempty array/],
    [{ steps: [{ stepPath: [`${reuseBase}shipping-address`], conditions: { [`${reuseBase}express`]: true } }] }, /not an expanded Step/],
    [{ steps: [{ stepPath: [], conditions: { [`${reuseBase}express`]: true } }] }, /nonempty array/],
    [{ steps: [{ stepPath: shippingPath, conditions: { [`${reuseBase}express`]: true } }, { stepPath: shippingPath, conditions: { [`${reuseBase}express`]: false } }] }, /conflicting boolean assumptions/],
    [{ conditions: { [`${reuseBase}express`]: true }, steps: [{ stepPath: shippingPath, conditions: { [`${reuseBase}express`]: false } }] }, /Conflicting assumptions for Condition/]
  ];
  for (const [raw, pattern] of badInputs) {
    assert.throws(() => normalizeConditionAssumptions(model, steps, raw), unsupported(pattern));
  }

  // Intended + explicit false fails at Step entry even when the guard is not offered by any candidate.
  const normConflict = normalizeConditionAssumptions(model, steps, { conditions: { [`${reuseBase}address-editable`]: false } });
  assert.throws(() => conditionContextFor(steps[0]!, normConflict), unsupported(/both intended by the Step and explicitly assumed false/));

  // Duplicate identical entries merge cleanly; outputs are deeply immutable.
  const norm = normalizeConditionAssumptions(model, steps, {
    conditions: { [`${reuseBase}express`]: true },
    steps: [
      { stepPath: shippingPath, conditions: { [`${reuseBase}express`]: true } },
      { stepPath: shippingPath, conditions: { [`${reuseBase}standard`]: false } }
    ]
  });
  assert.ok(Object.isFrozen(norm) && Object.isFrozen(norm.conditions) && Object.isFrozen(norm.steps));
  assert.ok(Object.isFrozen(steps) && Object.isFrozen(steps[0]) && Object.isFrozen(steps[0]!.scenarioPath) && Object.isFrozen(steps[0]!.effectiveConditions));
  assert.throws(() => { (norm.conditions as Record<string, boolean>)[`${reuseBase}express`] = false; }, TypeError);
  assert.throws(() => { (steps[0]!.effectiveConditions as string[]).push("urn:x"); }, TypeError);

  const ctx = conditionContextFor(steps[0]!, norm);
  assert.ok(Object.isFrozen(ctx) && Object.isFrozen(ctx.intended) && Object.isFrozen(ctx.assumptions));
  assert.throws(() => { (ctx.assumptions as Record<string, boolean>)[`${reuseBase}express`] = false; }, TypeError);

  // Plugin option parsing rejects malformed entries and forbidden traversal controls.
  const badOptions: readonly [Record<string, unknown>, RegExp][] = [
    [{ executionChoices: [] }, /Unknown option executionChoices/],
    [{ conditionAssumptions: {} }, /must be an array/],
    [{ conditionAssumptions: [{ conditions: { [`${reuseBase}express`]: true } }] }, /must specify at least test or select/],
    [{ conditionAssumptions: [{ segment: "a", select: `${reuseBase}checkout`, conditions: { [`${reuseBase}express`]: true } }] }, /segment requires .*test/],
    [{ conditionAssumptions: [{ select: "#relative", conditions: { [`${reuseBase}express`]: true } }] }, /select must be an absolute IRI/],
    [{ conditionAssumptions: [{ test: "t", stepPath: [], conditions: { [`${reuseBase}express`]: true } }] }, /nonempty array/],
    [{ conditionAssumptions: [{ test: "t", conditions: { [`${reuseBase}express`]: "true" } }] }, /strict boolean/],
    [{ conditionAssumptions: [{ test: "t", extra: 1, conditions: { [`${reuseBase}express`]: true } }] }, /Unknown option extra/]
  ];
  for (const [opts, pattern] of badOptions) {
    assert.throws(() => journeyMeshPlugin.parse(opts, {} as never), pattern);
  }
});

// ---------------------------------------------------------------------------
// 5. Occurrence-once relevance & policy output validation
// ---------------------------------------------------------------------------

test("occurrence-once omits already-decided unresolved work, blocks unsupported unguarded work, and walk rejects rogue policy outputs", async () => {
  // Already-decided retained source offering an unresolved guarded alternative omits it instead of blocking.
  const headerDoc = await readExecutable("website.yamlld");
  const headerState = ((headerDoc.nodes.find((n) => n.id === "urn:journey:header")!.states as Json[])[0]!);
  headerDoc["@context"] = [...(headerDoc["@context"] as string[]), "https://ujg.specs.openuji.org/ed/ns/condition.context.jsonld"];
  headerDoc.nodes.push({ id: "urn:cond:admin", type: "Condition" });
  (headerState.toEntryTransitions as Json[]).push({
    id: "urn:ct:admin-only", type: "CompositionTransition", toEntry: "urn:entry:overview", command: "urn:command:open-category", condition: "urn:cond:admin"
  });
  // Before header decides, both ct:open-category (unguarded) and ct:admin-only (unresolved) compete -> unresolved branch.
  await assert.rejects(compileDoc(headerDoc), unsupported(/Unresolved branch at urn:journey:header/));
  // With admin assumed false, open-category moves and decides header; on a direct walk where header is already decided, unresolved ct:admin-only is omitted before guard checks.
  const model = buildUjgModel(await loadUjgDocumentGraph(headerDoc as unknown as UjgDocument));
  const open = activateRoot(model, emptyConfiguration, "urn:entry:website").configuration;
  const headerOcc = [...open.journeys.values()].find((item) => item.journey === "urn:journey:header")!;
  const openCat = permittedMoves(model, open).find((item) => item.edge === "urn:ct:open-category")!;
  const decidedResult = occurrenceOnce(open, permittedMoves(model, open).filter((item) => item.source === headerOcc.id), [
    { candidate: openCat, before: open, required: false }
  ], new Map([[`${openCat.rule}\u0000${openCat.source}\u0000${openCat.sourceVertex}\u0000urn:ct:admin-only\u0000\u0000`, "unresolved guard urn:cond:admin"]]));
  assert.deepEqual(decidedResult.selected, []);
  assert.equal(decidedResult.omitted.length, 2);

  // Commandless unguarded transition still blocks in walk.
  const loginModel = buildUjgModel(await loadUjgDocumentGraph(new URL("example-05.yamlld", executable)));
  const loginStart = activateRoot(loginModel, emptyConfiguration, `${loginBase}account-entry`).configuration;
  const loginScope = [...loginStart.composites.values()][0]!.id;
  const loginKernel = kernelView(loginModel);
  const accept = loginKernel.permittedMoves(loginStart).find((item) => item.edge === `${loginBase}accept-credentials`)!;
  const rejectCand = loginKernel.permittedMoves(loginStart).find((item) => item.edge === `${loginBase}reject-credentials`)!;
  const validCtx = { intended: [`${loginBase}valid-credentials`], assumptions: {} };

  // Rogue progression policies: excluded, unresolved, fabricated, duplicate, or unsupported candidate rejected.
  const badProgressions: readonly [string, Progression, RegExp][] = [
    ["excluded", () => ({ selected: [rejectCand], omitted: [] }), /not an eligible kernel candidate/],
    ["fabricated", () => ({ selected: [{ ...accept, edge: "urn:fake" }], omitted: [] }), /not an eligible kernel candidate/],
    ["duplicate", () => ({ selected: [accept, accept], omitted: [] }), /duplicate candidate/]
  ];
  for (const [label, progression, pattern] of badProgressions) {
    assert.throws(
      () => walkWith(loginModel, loginStart, loginScope, { progression, scheduling: roundRobin }, 16, loginKernel, validCtx),
      unsupported(pattern),
      label
    );
  }
  // Rogue progression returning unresolved candidate when context is empty.
  assert.throws(
    () => walkWith(loginModel, loginStart, loginScope, { progression: () => ({ selected: [accept], omitted: [] }), scheduling: roundRobin }, 16, loginKernel),
    unsupported(/not an eligible kernel candidate/)
  );

  // Rogue scheduling policies: returning undefined on nonempty work, returning unselected candidate, returning candidate on empty work.
  const badSchedulers: readonly [string, WalkPolicies, RegExp][] = [
    ["drops work", { progression: occurrenceOnce, scheduling: () => undefined }, /dropped selected work/],
    ["outside selection", { progression: occurrenceOnce, scheduling: () => rejectCand }, /was not selected by progression/],
    ["invents on empty", { progression: () => ({ selected: [], omitted: [] }), scheduling: () => accept }, /selected no work/]
  ];
  for (const [label, policies, pattern] of badSchedulers) {
    assert.throws(
      () => walkWith(loginModel, loginStart, loginScope, policies, 16, loginKernel, validCtx),
      unsupported(pattern),
      label
    );
  }

  // Valid progression returning a shallow copy is canonicalized to the kernel candidate.
  const copyWalk = walkWith(loginModel, loginStart, loginScope, {
    progression: (_cfg, offered) => ({ selected: offered.length ? [{ ...offered[0]! }] : [], omitted: [] }),
    scheduling: (_cfg, selected) => (selected.length ? { ...selected[0]! } : undefined)
  }, 16, loginKernel, validCtx);
  assert.equal(copyWalk.moves[0]!.candidate.edge, `${loginBase}accept-credentials`);

  // Truly unsupported unguarded relevant work (commandless transition) blocks in walk.
  const cmdlessDoc = await readExecutable("website.yamlld");
  const contentJourney = cmdlessDoc.nodes.find((n) => n.id === "urn:journey:content")!;
  delete ((contentJourney.transitions as Json[])[0]!).command;
  await assert.rejects(compileDoc(cmdlessDoc), unsupported(/Blocked at urn:journey:content .*: urn:t:submit: a movement without a Command/));
});

// ---------------------------------------------------------------------------
// 6. Conservative footprints (continuedScope) & sorted conditionSetsOf
// ---------------------------------------------------------------------------

test("continuedScope computes an order-independent conservative transitive closure across multiple guarded continuations and conditionSetsOf is sorted", async () => {
  const buildChain = (reverseTransitions: boolean): Document => {
    const parentTransitions: Json[] = [
      { id: "urn:t:mid-stay", type: "Transition", from: "urn:s:mid", fromExit: "urn:x:leaf", to: "urn:s:mid-after", condition: "urn:c:stay" },
      { id: "urn:t:mid-exit", type: "Transition", from: "urn:s:mid", fromExit: "urn:x:leaf", to: "urn:x:mid-done", condition: "urn:c:bubble" }
    ];
    if (reverseTransitions) parentTransitions.reverse();
    return {
      "@context": [
        "https://ujg.specs.openuji.org/ed/ns/core.context.jsonld",
        "https://ujg.specs.openuji.org/ed/ns/graph.context.jsonld",
        "https://ujg.specs.openuji.org/ed/ns/condition.context.jsonld"
      ],
      id: "urn:doc:footprint-closure",
      type: "UJGDocument",
      nodes: [
        {
          id: "urn:j:root", type: "Journey", defaultEntry: "urn:e:root",
          entries: [{ id: "urn:e:root", type: "JourneyEntry", state: "urn:s:outer" }],
          states: [
            { id: "urn:s:outer", type: "CompositeState", label: "Outer", subjourneys: ["urn:j:mid", "urn:j:sib"] },
            { id: "urn:s:root-done", type: "State" }
          ],
          transitions: [{ id: "urn:t:root-cont", type: "Transition", from: "urn:s:outer", fromExit: "urn:x:mid-done", to: "urn:s:root-done" }]
        },
        {
          id: "urn:j:mid", type: "Journey", defaultEntry: "urn:e:mid",
          entries: [{ id: "urn:e:mid", type: "JourneyEntry", state: "urn:s:mid" }],
          states: [
            { id: "urn:s:mid", type: "CompositeState", label: "Mid", subjourneys: ["urn:j:leaf"] },
            { id: "urn:s:mid-after", type: "State" }
          ],
          exits: [{ id: "urn:x:mid-done", type: "JourneyExit" }],
          transitions: parentTransitions
        },
        {
          id: "urn:j:leaf", type: "Journey", defaultEntry: "urn:e:leaf",
          entries: [{ id: "urn:e:leaf", type: "JourneyEntry", state: "urn:s:leaf" }],
          states: [{ id: "urn:s:leaf", type: "State" }],
          exits: [{ id: "urn:x:leaf", type: "JourneyExit" }],
          transitions: [{ id: "urn:t:leaf-go", type: "Transition", from: "urn:s:leaf", to: "urn:x:leaf", command: "urn:c:go" }]
        },
        {
          id: "urn:j:sib", type: "Journey", defaultEntry: "urn:e:sib",
          entries: [{ id: "urn:e:sib", type: "JourneyEntry", state: "urn:s:sib" }],
          states: [{ id: "urn:s:sib", type: "State" }],
          transitions: []
        },
        { id: "urn:c:go", type: "Command" },
        { id: "urn:c:stay", type: "Condition" },
        { id: "urn:c:bubble", type: "Condition" },
        { id: "urn:set:z", type: "ConditionalTransitionSet", conditionTransitions: ["urn:t:mid-stay", "urn:t:mid-exit"] },
        { id: "urn:set:a", type: "ConditionalTransitionSet", conditionTransitions: ["urn:t:mid-stay", "urn:t:mid-exit"] }
      ]
    };
  };

  const forward = buildUjgModel(await loadUjgDocumentGraph(buildChain(false) as unknown as UjgDocument));
  const reversed = buildUjgModel(await loadUjgDocumentGraph(buildChain(true) as unknown as UjgDocument));
  assert.deepEqual(conditionSetsOf(forward, "urn:t:mid-stay"), ["urn:set:a", "urn:set:z"]);
  assert.deepEqual(conditionSetsOf(reversed, "urn:t:mid-stay"), ["urn:set:a", "urn:set:z"]);

  for (const model of [forward, reversed]) {
    const kernel = createKernel(model);
    const cfg = kernel.open({ entry: "urn:e:root" });
    const leafGo = kernel.candidates(cfg).find((item) => item.edge === "urn:t:leaf-go")!;
    const rootOcc = [...cfg.journeys.values()].find((item) => item.journey === "urn:j:root")!.id;
    const sibOcc = [...cfg.journeys.values()].find((item) => item.journey === "urn:j:sib")!.id;
    const fp = kernel.footprint(cfg, leafGo);
    assert.ok(fp.writes.has(rootOcc) && fp.writes.has(sibOcc), "conservative footprint must reach root and outer sibling regardless of transition order");
  }
});

// ---------------------------------------------------------------------------
// 7. Scenario replay authority & forgery resistance
// ---------------------------------------------------------------------------

test("Scenario replay rejects forged, omitted, out-of-order, borrowed, excluded or ambiguous Steps, derived provenance, and conditionExcluded injection", async () => {
  const loginModel = buildUjgModel(await loadUjgDocumentGraph(new URL("example-05.yamlld", executable)));
  const authSuccess = scenarioAuthority(loginModel, `${loginBase}successful-login`);
  const session: SessionKey = { personaId: `${loginBase}user`, touchpointId: `${loginBase}web` };
  const openStep: ProposedStep = {
    open: { entry: `${loginBase}account-entry`, session },
    provenance: {
      scenarioId: `${loginBase}successful-login`,
      phaseId: `${loginBase}successful-login`,
      scenarioPath: [`${loginBase}successful-login-step`],
      stepId: `${loginBase}successful-login-step`,
      effectiveConditions: [`${loginBase}valid-credentials`]
    }
  };
  const cfg = kernelView(loginModel).open(openStep.open);
  const acceptRef = candidateRef(kernelView(loginModel).candidates(cfg).find((item) => item.edge === `${loginBase}accept-credentials`)!);
  const rejectRef = candidateRef(kernelView(loginModel).candidates(cfg).find((item) => item.edge === `${loginBase}reject-credentials`)!);

  // 0 or 2 proposals, wrong proposal name, missing Steps, extra arrival.
  assert.throws(() => replay(loginModel, { name: "scenario" }, [], undefined, authSuccess), unsupported(/expects 1 proposal/));
  assert.throws(() => replay(loginModel, { name: "scenario" }, [{ name: "wrong", steps: [openStep] }], undefined, authSuccess), unsupported(/does not match selected Scenario/));
  assert.throws(() => replay(loginModel, { name: "scenario" }, [{ name: `${loginBase}successful-login`, steps: [] }], undefined, authSuccess), unsupported(/ends after 0 of 1/));
  assert.throws(() => replay(loginModel, { name: "scenario" }, [{ name: `${loginBase}successful-login`, steps: [openStep, openStep] }], undefined, authSuccess), unsupported(/already visited/));

  // Hand-crafted Scenario proposal taking the excluded #reject-credentials transition is rejected by replay.
  assert.throws(
    () => replay(loginModel, { name: "scenario" }, [{
      name: `${loginBase}successful-login`,
      steps: [openStep, { move: rejectRef, session, provenance: openStep.provenance }]
    }], undefined, authSuccess),
    unsupported(/excluded under Scenario Conditions/)
  );

  // Move cannot switch Step authority.
  assert.throws(
    () => replay(loginModel, { name: "scenario" }, [{
      name: `${loginBase}successful-login`,
      steps: [openStep, { move: acceptRef, session, provenance: { ...openStep.provenance, stepId: `${loginBase}failed-login-step` } }]
    }], undefined, authSuccess),
    unsupported(/move cannot change Scenario Step authority/)
  );

  // Derived Condition provenance keys and conditionExcluded evidence are rejected even when empty.
  for (const key of ["conditionPremises", "guardCondition", "conditionSets", "eligibilityBasis"]) {
    assert.throws(
      () => replay(loginModel, { name: "scenario" }, [{
        name: `${loginBase}successful-login`,
        steps: [{ ...openStep, provenance: { ...openStep.provenance, [key]: "forged" } }]
      }], undefined, authSuccess),
      unsupported(new RegExp(`provenance ${key} is replay-derived`))
    );
  }
  assert.throws(
    () => replay(loginModel, { name: "scenario" }, [{
      name: `${loginBase}successful-login`,
      steps: [openStep, { move: acceptRef, session, provenance: openStep.provenance }],
      evidence: { conditionExcluded: ["forged"] }
    }], undefined, authSuccess),
    unsupported(/evidence conditionExcluded is replay's own/)
  );

  // Same-subject reuse: billing Step cannot authorize the already-experienced shipping occurrence or reopen the session.
  const reuseModel = buildUjgModel(await loadUjgDocumentGraph(new URL("example-04-reuse.yamlld", executable)));
  const reuseAuth = scenarioAuthority(reuseModel, `${reuseBase}checkout`);
  const shopper: SessionKey = { personaId: `${reuseBase}shopper`, touchpointId: `${reuseBase}web` };
  const shipProv = {
    scenarioId: `${reuseBase}address`, phaseId: `${reuseBase}address`,
    scenarioPath: [`${reuseBase}shipping-address`, `${reuseBase}enter-address`],
    stepId: `${reuseBase}enter-address`, effectiveConditions: [`${reuseBase}address-editable`, `${reuseBase}shipping-required`]
  };
  const billProv = {
    scenarioId: `${reuseBase}address`, phaseId: `${reuseBase}address`,
    scenarioPath: [`${reuseBase}billing-address`, `${reuseBase}enter-address`],
    stepId: `${reuseBase}enter-address`, effectiveConditions: [`${reuseBase}address-editable`, `${reuseBase}billing-required`]
  };
  // Trying to arrive at billing on the same experienced occurrence fails.
  assert.throws(
    () => replay(reuseModel, { name: "scenario" }, [{
      name: `${reuseBase}checkout`,
      steps: [{ open: { entry: `${reuseBase}account-entry`, session: shopper }, provenance: shipProv }, { arrive: { session: shopper, subject: `${reuseBase}address-form` }, provenance: billProv }]
    }], undefined, reuseAuth),
    unsupported(/retained occurrence already experienced/)
  );
  // Trying to reopen the session for billing fails.
  assert.throws(
    () => replay(reuseModel, { name: "scenario" }, [{
      name: `${reuseBase}checkout`,
      steps: [
        { open: { entry: `${reuseBase}account-entry`, session: shopper }, provenance: shipProv },
        { open: { entry: `${reuseBase}account-entry`, session: shopper }, provenance: billProv }
      ]
    }], undefined, reuseAuth),
    unsupported(/Scenario arrival cannot reopen a session/)
  );
  // Out-of-order Step (billing before shipping) fails.
  assert.throws(
    () => replay(reuseModel, { name: "scenario" }, [{
      name: `${reuseBase}checkout`,
      steps: [{ open: { entry: `${reuseBase}account-entry`, session: shopper }, provenance: billProv }]
    }], undefined, reuseAuth),
    unsupported(/Scenario provenance scenarioPath does not match expected Step/)
  );

  // Authoritative move references seen by check providers match the lowered transition operation.
  let seenMoveRefs: Record<string, unknown> | undefined;
  const spyProvider: CheckProvider = {
    checks(path) {
      seenMoveRefs = path.moves[0]!.references as Record<string, unknown>;
      return [{ kind: "urn:check:spy", after: path.moves[0]!.ref }];
    }
  };
  const checkedPlan = await compile("example-05.yamlld", {
    journeyId: `${loginBase}successful-login`,
    conditionAssumptions: { conditions: { [`${loginBase}valid-credentials`]: true } },
    checks: ["spy/check"],
    checkProviders: { "spy/check": spyProvider }
  });
  const opRefs = refs(checkedPlan.operations[1]!);
  assert.equal(seenMoveRefs?.guardCondition, opRefs.guardCondition);
  assert.deepEqual(seenMoveRefs?.conditionSets, opRefs.conditionSets);
  assert.equal(seenMoveRefs?.eligibilityBasis, opRefs.eligibilityBasis);
  assert.deepEqual(seenMoveRefs?.conditionPremises, opRefs.conditionPremises);
  assert.equal(checkedPlan.checks![0]!.source?.references?.guardCondition, `${loginBase}valid-credentials`);
});

// ---------------------------------------------------------------------------
// 8. Multi-child coverage, deferred vs excluded evidence, quiescence & determinism
// ---------------------------------------------------------------------------

test("conditional-multichild keeps permitted excluded siblings, deferred scope-left work, and notReached distinct, and is invariant under shuffling", async () => {
  const assumptions: ConditionAssumptions = {
    conditions: { [`${multiBase}auto-save`]: false, [`${multiBase}sync-enabled`]: false }
  };
  const plan = await compile("conditional-multichild.yamlld", { conditionAssumptions: assumptions });
  assert.deepEqual(movesOf(plan), [`${multiBase}ct-open-editor`, `${multiBase}finish-ok`, `${multiBase}cont-ok`]);
  assert.deepEqual(statesOf(plan).at(-1), `${multiBase}done-ok`);

  const excluded = plan.source!.references!.conditionExcluded as string[];
  const left = plan.source!.references!.scopeLeft as string[];
  const unreached = plan.source!.references!.notReached as string[];

  // #draft-auto was permitted and assumed-false when #ct-open-editor replaced #main-start -> in BOTH conditionExcluded and scopeLeft (excluded).
  assert.ok(excluded.some((line) => line.includes("#draft-auto") && line.includes("assumed false")));
  assert.ok(left.some((line) => line.includes("#draft-auto") && line.includes("left by") && line.includes("#ct-open-editor") && line.includes("excluded: guard")));

  // #ct-open-preview, #finish-fail, #cont-alt, and #side-sync are in conditionExcluded.
  for (const edge of ["#ct-open-preview", "#finish-fail", "#cont-alt", "#side-sync"]) {
    assert.ok(excluded.some((line) => line.includes(edge)), `expected ${edge} in conditionExcluded`);
    assert.ok(!unreached.includes(`${multiBase}${edge.slice(1)}`), `excluded ${edge} must not be in notReached`);
  }

  // At required #cont-ok, removed sibling work (#nav and #sidebar) is deferred by required precedence -> reported as deferred in scopeLeft, never notReached.
  // #nav's composition target (#main) already exited so #ct-open-editor is deferred + unsupported, while #side-sync is strictly deferred.
  assert.ok(left.some((line) => line.includes("#ct-open-editor") && line.includes("left by") && line.includes("#cont-ok") && line.includes("(deferred; unsupported:")));
  assert.ok(left.some((line) => line.includes("#side-sync") && line.includes("left by") && line.includes("#cont-ok") && line.includes("(deferred)")));
  assert.deepEqual(unreached, []);

  // All-false optional set at quiescence records exclusions without moving.
  const quiescent = await compile("example-05.yamlld", {
    journeyId: `${loginBase}successful-login`,
    // Remove Step condition by modifying an in-memory copy to test pure all-false quiescence.
    conditionAssumptions: undefined
  });
  assert.ok(quiescent.operations.length > 0);
  const allFalseDoc = await readExecutable("example-05.yamlld");
  allFalseDoc.nodes.find((node) => node.id === "#successful-login-step")!.conditions = [];
  const quiescentPlan = await compileDoc(allFalseDoc, {
    journeyId: `${loginBase}successful-login`,
    conditionAssumptions: { conditions: { [`${loginBase}valid-credentials`]: false, [`${loginBase}invalid-credentials`]: false } }
  });
  assert.deepEqual(movesOf(quiescentPlan), []);
  assert.deepEqual(quiescentPlan.source!.references!.endpoints, [`${loginBase}successful-login-step: quiescent`]);
  const qExcluded = quiescentPlan.source!.references!.conditionExcluded as string[];
  assert.equal(qExcluded.length, 2);
  assert.deepEqual(quiescentPlan.source!.references!.notReached, []);

  // Determinism under shuffled nodes, sets, transitions, subjourneys, conditions, and assumption order.
  const shuffle = (doc: Document): Document => {
    const copy = structuredClone(doc);
    copy.nodes.reverse();
    const visit = (val: unknown): void => {
      if (Array.isArray(val)) { val.forEach(visit); return; }
      if (!val || typeof val !== "object") return;
      const obj = val as Json;
      for (const key of ["subjourneys", "conditions", "states", "transitions", "entries", "toEntryTransitions", "conditionTransitions"]) {
        if (Array.isArray(obj[key])) (obj[key] as unknown[]).reverse();
      }
      Object.values(obj).forEach(visit);
    };
    visit(copy.nodes);
    return copy;
  };
  const shuffledPlan = await compileDoc(shuffle(await readExecutable("conditional-multichild.yamlld")), {
    conditionAssumptions: { conditions: { [`${multiBase}sync-enabled`]: false, [`${multiBase}auto-save`]: false } }
  });
  assert.deepEqual(shuffledPlan, plan);

  // Unconditioned plans stay clean: no conditionExcluded or conditionPremises keys added.
  for (const name of ["website.yamlld", "dialog.yamlld", "example-04-reuse.yamlld"]) {
    const clean = await compile(name);
    assert.equal("conditionExcluded" in clean.source!.references!, false, `${name} should omit empty conditionExcluded`);
    assert.ok(clean.operations.every((op) => !("conditionPremises" in refs(op)) && !("guardCondition" in refs(op)) && !("eligibilityBasis" in refs(op))));
  }
});

// ---------------------------------------------------------------------------
// 9. Extension boundary (D19): structural guarded paths, no Scenario context/assumptions
// ---------------------------------------------------------------------------

test("extension resolvers receive unchanged ResolveInput, propose structural guarded alternatives without assumptions, and cannot forge Scenario authority", async () => {
  const seenKeys: string[][] = [];
  const loginOpen = { entry: `${loginBase}account-entry`, session: { personaId: `${loginBase}user`, touchpointId: `${loginBase}web` } };

  const structuralResolver = (edge: string): Resolver => ({
    name: "structural",
    resolve(input: ResolveInput) {
      seenKeys.push(Object.keys(input).sort());
      return edgePath("structural", loginOpen, [edge]).resolve(input);
    }
  });

  // Both guarded alternatives over the same shared Command replay cleanly without any assumptions.
  const acceptPlan = await compile("example-05.yamlld", {
    journeyId: `${loginBase}account`,
    resolver: { use: "ext/accept" },
    resolvers: { "ext/accept": structuralResolver(`${loginBase}accept-credentials`) }
  });
  const rejectPlan = await compile("example-05.yamlld", {
    journeyId: `${loginBase}account`,
    resolver: { use: "ext/reject" },
    resolvers: { "ext/reject": structuralResolver(`${loginBase}reject-credentials`) }
  });

  assert.deepEqual(seenKeys, [["kernel", "model", "selection"], ["kernel", "model", "selection"]]);
  assert.deepEqual(movesOf(acceptPlan), [`${loginBase}accept-credentials`]);
  assert.deepEqual(statesOf(acceptPlan), [`${loginBase}credentials`, `${loginBase}authenticated`]);
  assert.deepEqual(movesOf(rejectPlan), [`${loginBase}reject-credentials`]);
  assert.deepEqual(statesOf(rejectPlan), [`${loginBase}credentials`, `${loginBase}login-error`]);

  // Graph-derived guard/set metadata only; NO eligibilityBasis, conditionPremises, Scenario fields, or conditionExcluded.
  const extMove = acceptPlan.operations[1]!;
  assert.equal(refs(extMove).guardCondition, `${loginBase}valid-credentials`);
  assert.deepEqual(refs(extMove).conditionSets, [`${loginBase}login-result`]);
  assert.equal("eligibilityBasis" in refs(extMove), false);
  assert.equal("conditionPremises" in refs(extMove), false);
  assert.equal("stepId" in refs(extMove), false);
  assert.equal("scenarioPath" in refs(extMove), false);
  assert.equal("conditionExcluded" in acceptPlan.source!.references!, false);

  // Structural extension may choose one of several permitted guarded required continuations as separate proposals.
  const multiOpen = { entry: `${multiBase}app-entry`, session: { personaId: `${multiBase}editor-user`, touchpointId: `${multiBase}web` } };
  const routeOk = await compile("conditional-multichild.yamlld", {
    ...followEdges(multiOpen, [`${multiBase}ct-open-editor`, `${multiBase}finish-ok`, `${multiBase}cont-ok`])
  });
  const routeAlt = await compile("conditional-multichild.yamlld", {
    ...followEdges(multiOpen, [`${multiBase}ct-open-editor`, `${multiBase}finish-ok`, `${multiBase}cont-alt`])
  });
  assert.equal(statesOf(routeOk).at(-1), `${multiBase}done-ok`);
  assert.equal(statesOf(routeAlt).at(-1), `${multiBase}done-alt`);
  // Skipping the required continuation still fails for extensions.
  await assert.rejects(
    compile("conditional-multichild.yamlld", { ...followEdges(multiOpen, [`${multiBase}ct-open-editor`, `${multiBase}finish-ok`]) }),
    unsupported(/ends before the required exit continuation/)
  );

  // Extension cannot forge Scenario provenance or claim Scenario authority via proposal.name, nor supply conditionExcluded.
  const model = buildUjgModel(await loadUjgDocumentGraph(new URL("example-05.yamlld", executable)));
  const forgedNameProposal: PathProposal[] = [{
    name: `${loginBase}successful-login`,
    steps: [{ open: loginOpen, provenance: { stepId: `${loginBase}successful-login-step` } }]
  }];
  assert.throws(() => replay(model, { name: "ext/forger" }, forgedNameProposal), unsupported(/provenance stepId requires Scenario authority/));
  for (const key of ["scenarioId", "phaseId", "scenarioPath", "stepId", "effectiveConditions"]) {
    assert.throws(
      () => replay(model, { name: "ext/forger" }, [{ name: "p", steps: [{ open: loginOpen, provenance: { [key]: "forged" } }] }]),
      unsupported(new RegExp(`provenance ${key} requires Scenario authority`))
    );
  }
  assert.throws(
    () => replay(model, { name: "ext/forger" }, [{ name: "p", steps: [{ open: loginOpen }], evidence: { conditionExcluded: ["fake"] } }]),
    unsupported(/evidence conditionExcluded is replay's own/)
  );

  // Direct compile assumptions on a non-Scenario resolver fail clearly.
  await assert.rejects(
    compile("example-05.yamlld", {
      journeyId: `${loginBase}account`,
      resolver: { use: "ext/accept" },
      resolvers: { "ext/accept": structuralResolver(`${loginBase}accept-credentials`) },
      conditionAssumptions: { conditions: { [`${loginBase}valid-credentials`]: true } }
    }),
    unsupported(/Condition assumptions apply only to the built-in scenario resolver, not ext\/accept/)
  );

  // Plugin matched assumptions on an extension item fail; unmatched Scenario assumptions do not interfere.
  const settings = await journeyMeshPlugin.parse({
    conditionAssumptions: [
      { test: "t1", segment: "ext-item", conditions: { [`${loginBase}valid-credentials`]: true } },
      { test: "t1", segment: "login-item", select: `${loginBase}successful-login`, conditions: { [`${loginBase}valid-credentials`]: true } }
    ]
  }, {} as never);
  const pluginCompiler = await journeyMeshPlugin.create(settings, {} as never, {
    extensions: { ext: { resolvers: { accept: structuralResolver(`${loginBase}accept-credentials`) } } }
  });
  const loginFile = fileURLToPath(new URL("example-05.yamlld", executable));
  await assert.rejects(
    pluginCompiler.compile(loginFile, `${loginBase}account`, { testId: "t1", segment: "ext-item", resolver: { use: "ext/accept" } }),
    unsupported(/Condition assumptions matched journey item ext-item using non-Scenario resolver ext\/accept/)
  );
  const unaffected = await pluginCompiler.compile(loginFile, `${loginBase}account`, { testId: "t1", segment: "other-item", resolver: { use: "ext/accept" } });
  assert.deepEqual(movesOf(unaffected), [`${loginBase}accept-credentials`]);
});

// ---------------------------------------------------------------------------
// 10. Stage 6a/6b interaction: guarded invocation, returns & focus checks
// ---------------------------------------------------------------------------

test("Stage 6a/6b interaction: a guarded InvokingTransition is valid ED but unsupported; guarded invocation paths preserve lifecycle and focus-restore checks", async () => {
  // 1. The pinned ED allows `condition` on InvokingTransition: the document is valid UJG, yet this binding does not
  //    execute a guarded invocation, even under a true premise (unsupported-feature, not invalid-document).
  const guardedInv = await readExecutable("dialog.yamlld");
  guardedInv["@context"] = [...(guardedInv["@context"] as string[]), "https://ujg.specs.openuji.org/ed/ns/condition.context.jsonld"];
  guardedInv.nodes.push({ id: "urn:cond:open", type: "Condition" });
  const pageState = (guardedInv.nodes.find((n) => n.id === "urn:journey:page")!.states as Json[])[0]!;
  ((pageState.toEntryTransitions as Json[])[0]!).condition = "urn:cond:open";
  await loadUjgDocumentGraph(guardedInv as unknown as UjgDocument);
  await assert.rejects(
    compileDoc(guardedInv, { journeyId: "urn:scenario:share", conditionAssumptions: { conditions: { "urn:cond:open": true } } }),
    unsupported(/urn:inv:open-share: guarded movement selection needs Condition resolution/)
  );

  // 2. Guarded branch leading into invocation vs guarded bypass branch, plus guarded exits inside invoked dialog.
  const doc = await readExecutable("dialog.yamlld");
  doc["@context"] = [...(doc["@context"] as string[]), "https://ujg.specs.openuji.org/ed/ns/condition.context.jsonld"];
  const pageJourney = doc.nodes.find((n) => n.id === "urn:journey:page")!;
  (pageJourney.entries as Json[]).push({ id: "urn:entry:gate", type: "JourneyEntry", state: "urn:state:gate" });
  pageJourney.defaultEntry = "urn:entry:gate";
  (pageJourney.states as Json[]).push(
    { id: "urn:state:gate", type: "State", label: "Gate" },
    { id: "urn:state:bypassed", type: "State", label: "Bypassed" }
  );
  pageJourney.transitions = [
    { id: "urn:t:enter-share", type: "Transition", from: "urn:state:gate", to: "urn:state:page", command: "urn:command:share", condition: "urn:cond:use-dialog" },
    { id: "urn:t:skip-share", type: "Transition", from: "urn:state:gate", to: "urn:state:bypassed", command: "urn:command:share", condition: "urn:cond:skip-dialog" }
  ];
  // Guarded exits inside invoked dialog + guarded parent scope-leave that must NOT cancel suspended source.
  const dialogJourney = doc.nodes.find((n) => n.id === "urn:journey:dialog")!;
  (dialogJourney.exits as Json[]).push({ id: "urn:exit:dialog-cancelled", type: "JourneyExit", label: "Cancelled" });
  dialogJourney.transitions = [
    { id: "urn:t:close", type: "Transition", from: "urn:state:dialog", to: "urn:exit:dialog-closed", command: "urn:command:close", condition: "urn:cond:confirm-close" },
    { id: "urn:t:cancel", type: "Transition", from: "urn:state:dialog", to: "urn:exit:dialog-cancelled", command: "urn:command:close", condition: "urn:cond:cancel-close" }
  ];
  const appJourney = doc.nodes.find((n) => n.id === "urn:journey:app")!;
  (appJourney.states as Json[]).push({ id: "urn:state:away", type: "State", label: "Away" });
  appJourney.transitions = [
    { id: "urn:t:leave-app", type: "Transition", from: "urn:state:app", to: "urn:state:away", command: "urn:command:close", condition: "urn:cond:escape-app" }
  ];
  // Add observations for new states + conditions + sets + bypass Scenario.
  for (const [id, name] of [["urn:state:gate", "Gate"], ["urn:state:bypassed", "Bypassed"], ["urn:state:away", "Away"]]) {
    doc.nodes.push(
      { id: `${id}-surface`, type: "Surface", graphNode: id },
      { id: `${id}-binding`, type: "ObservationBinding", observeSurface: `${id}-surface`, observationEvent: "urn:observation-event:presence", expectedMatchCount: 1, locators: [`${id}-loc`] },
      { id: `${id}-loc`, type: "AccessibleLocator", role: "region", accessibleName: `${id}-name` },
      { id: `${id}-name`, type: "MessageMeta", defaultLocale: "urn:locale:en" },
      { id: `${id}-name-en`, type: "Message", messageMeta: `${id}-name`, locale: "urn:locale:en", messageValue: name }
    );
  }
  doc.nodes.push(
    { id: "urn:cond:use-dialog", type: "Condition" },
    { id: "urn:cond:skip-dialog", type: "Condition" },
    { id: "urn:cond:confirm-close", type: "Condition" },
    { id: "urn:cond:cancel-close", type: "Condition" },
    { id: "urn:cond:escape-app", type: "Condition" },
    { id: "urn:set:gate", type: "ConditionalTransitionSet", conditionTransitions: ["urn:t:enter-share", "urn:t:skip-share"] },
    { id: "urn:set:dialog-exit", type: "ConditionalTransitionSet", conditionTransitions: ["urn:t:close", "urn:t:cancel"] },
    { id: "urn:scenario:bypass", type: "Scenario" },
    { id: "urn:step:bypass", type: "Step", scenario: "urn:scenario:bypass", subject: "urn:state:app", conditions: ["urn:cond:skip-dialog"] }
  );
  doc.nodes.find((n) => n.id === "urn:step:share")!.conditions = ["urn:cond:use-dialog", "urn:cond:confirm-close"];

  // Guarded Scenario path into invocation + guarded return emits focus-restore check with authoritative return refs.
  const sharePlan = await compileDoc(doc, {
    journeyId: "urn:scenario:share",
    checks: ["focus/restore"],
    checkProviders: { "focus/restore": focusRestoreCheckProvider }
  });
  assert.deepEqual(movesOf(sharePlan), ["urn:t:enter-share", "urn:inv:open-share", "urn:t:close"]);
  assert.equal(sharePlan.checks?.length, 1);
  const check = sharePlan.checks![0]!;
  assert.equal(check.target, sharePlan.operations.find((op) => refs(op).graphNodeId === "urn:inv:open-share")!.id);
  assert.equal(check.at, sharePlan.operations.at(-1)!.id);
  assert.equal(check.source?.references?.guardCondition, "urn:cond:confirm-close");
  assert.equal(check.source?.references?.eligibilityBasis, "intended");

  // Bypass branch never invokes -> emits NO check.
  const bypassPlan = await compileDoc(doc, {
    journeyId: "urn:scenario:bypass",
    checks: ["focus/restore"],
    checkProviders: { "focus/restore": focusRestoreCheckProvider }
  });
  assert.deepEqual(movesOf(bypassPlan), ["urn:t:skip-share"]);
  assert.equal("checks" in bypassPlan, false);

  // Unresolved guarded exit inside invoked dialog fails; false guarded exits fail as unfinished invocation.
  const noClose = structuredClone(doc);
  noClose.nodes.find((n) => n.id === "urn:step:share")!.conditions = ["urn:cond:use-dialog"];
  await assert.rejects(compileDoc(noClose, { journeyId: "urn:scenario:share" }), unsupported(/Unresolved branch at urn:journey:dialog/));
  await assert.rejects(
    compileDoc(noClose, {
      journeyId: "urn:scenario:share",
      conditionAssumptions: { conditions: { "urn:cond:confirm-close": false, "urn:cond:cancel-close": false } }
    }),
    unsupported(/Step ends with unfinished invocation urn:inv:open-share/)
  );

  // Guarded parent scope replacement cannot remove suspended source even with positive premise.
  const model = buildUjgModel(await loadUjgDocumentGraph(doc as unknown as UjgDocument));
  const kernel = createKernel(model);
  const startCfg = kernel.open({ entry: "urn:entry:app" });
  const afterGate = kernel.apply(startCfg, kernel.permittedMoves(startCfg).find((item) => item.edge === "urn:t:enter-share")!);
  const duringDialog = kernel.apply(afterGate, kernel.permittedMoves(afterGate).find((item) => item.edge === "urn:inv:open-share")!);
  const leaveApp = kernel.candidates(duringDialog).find((item) => item.edge === "urn:t:leave-app")!;
  assert.equal(leaveApp.supported, false);
  assert.match(leaveApp.reason!, /leaving suspended source .* while invocation urn:inv:open-share/);
  const appOcc = [...duringDialog.journeys.values()].find((item) => item.journey === "urn:journey:app")!.id;
  const visitor: SessionKey = { personaId: "urn:persona:visitor", touchpointId: "urn:touchpoint:web" };
  const authEscape = scenarioAuthority(model, "urn:scenario:share", { conditions: { "urn:cond:escape-app": true } });
  const shareProv = {
    scenarioId: "urn:scenario:share", phaseId: "urn:scenario:share",
    scenarioPath: ["urn:step:share"], stepId: "urn:step:share",
    effectiveConditions: ["urn:cond:confirm-close", "urn:cond:use-dialog"]
  };
  assert.throws(
    () => replay(model, { name: "scenario" }, [{
      name: "urn:scenario:share",
      steps: [
        { open: { entry: "urn:entry:app", session: visitor }, provenance: shareProv },
        { move: candidateRef(kernel.permittedMoves(startCfg).find((item) => item.edge === "urn:t:enter-share")!), session: visitor, provenance: shareProv },
        { move: candidateRef(kernel.permittedMoves(afterGate).find((item) => item.edge === "urn:inv:open-share")!), session: visitor, provenance: shareProv },
        { move: { rule: "transition", edge: "urn:t:leave-app", source: appOcc }, session: visitor, provenance: shareProv }
      ]
    }], kernel, authEscape),
    unsupported(/is proposed while invocation urn:inv:open-share .* is active/)
  );

  // Structural extension proposal with guarded return emits focus-restore check without Condition assumptions.
  const extReturnPlan = await compileDoc(doc, {
    ...followEdges({ entry: "urn:entry:app", session: visitor }, ["urn:t:enter-share", "urn:inv:open-share", "urn:t:cancel"]),
    checks: ["focus/restore"],
    checkProviders: { "focus/restore": focusRestoreCheckProvider }
  });
  assert.deepEqual(movesOf(extReturnPlan), ["urn:t:enter-share", "urn:inv:open-share", "urn:t:cancel"]);
  assert.equal(extReturnPlan.checks?.length, 1);
  assert.equal(extReturnPlan.checks![0]!.target, extReturnPlan.operations.find((op) => refs(op).graphNodeId === "urn:inv:open-share")!.id);
  assert.equal(extReturnPlan.checks![0]!.source?.references?.guardCondition, "urn:cond:cancel-close");
  assert.equal("eligibilityBasis" in (extReturnPlan.checks![0]!.source?.references ?? {}), false);
});

test("checkpoint flushing across sessions never leaks incoming Step work into an outgoing Step's coverage", async () => {
  const doc = await readExecutable("alice-bob-alice.yamlld");
  doc["@context"] = [...(doc["@context"] as string[]), "https://ujg.specs.openuji.org/ed/ns/condition.context.jsonld"];
  const alice2 = doc.nodes.find((n) => n.id === "urn:j:alice-second")!;
  (alice2.states as Json[]).push({ id: "urn:s:alice-alt", type: "State", label: "Alice alt" });
  (alice2.transitions as Json[])[0]!.condition = "urn:cond:alice-primary";
  (alice2.transitions as Json[]).push({
    id: "urn:t:alice-alt", type: "Transition", from: "urn:s:alice-b", to: "urn:s:alice-alt", command: "urn:c:alice-c", condition: "urn:cond:alice-alt"
  });
  doc.nodes.push(
    { id: "urn:s:alice-alt-surface", type: "Surface", graphNode: "urn:s:alice-alt" },
    { id: "urn:s:alice-alt-binding", type: "ObservationBinding", observeSurface: "urn:s:alice-alt-surface", observationEvent: "urn:observation-event:presence", expectedMatchCount: 1, locators: ["urn:s:alice-alt-loc"] },
    { id: "urn:s:alice-alt-loc", type: "AccessibleLocator", role: "region" },
    { id: "urn:cond:alice-primary", type: "Condition" },
    { id: "urn:cond:alice-alt", type: "Condition" },
    { id: "urn:set:alice-2", type: "ConditionalTransitionSet", conditionTransitions: ["urn:t:alice-c", "urn:t:alice-alt"] }
  );
  doc.nodes.find((n) => n.id === "urn:step:alice-2")!.conditions = ["urn:cond:alice-primary"];
  // Give alice-1 opposite assumption (alice-primary: false) to prove alice-2 is NOT evaluated under alice-1 during Bob's flush.
  const plan = await compileDoc(doc, {
    journeyId: "urn:scenario:handover",
    conditionAssumptions: { steps: [{ stepPath: ["urn:step:alice-1"], conditions: { "urn:cond:alice-primary": false } }] }
  });
  const excluded = plan.source!.references!.conditionExcluded as string[];
  assert.equal(excluded.length, 1);
  assert.match(excluded[0]!, /^urn:step:alice-2: urn:t:alice-alt /);
  assert.ok(!excluded.some((line) => line.startsWith("urn:step:alice-1:")), "incoming alice-2 work must never be attributed to outgoing alice-1");
});

test("forged Step change during invocation return fails, and guarded CompositionTransition cannot replace a suspended source", async () => {
  const doc = await readExecutable("dialog.yamlld");
  doc["@context"] = [...(doc["@context"] as string[]), "https://ujg.specs.openuji.org/ed/ns/condition.context.jsonld"];
  const app = doc.nodes.find((n) => n.id === "urn:journey:app")!;
  const appState = (app.states as Json[])[0]!;
  (appState.subjourneys as string[]).push("urn:journey:sib");
  doc.nodes.push(
    {
      id: "urn:journey:sib", type: "Journey", defaultEntry: "urn:entry:sib",
      entries: [{ id: "urn:entry:sib", type: "JourneyEntry", state: "urn:state:sib" }],
      states: [{
        id: "urn:state:sib", type: "State", label: "Sibling",
        toEntryTransitions: [{ id: "urn:ct:hijack", type: "CompositionTransition", toEntry: "urn:entry:other-page", command: "urn:command:share", condition: "urn:cond:hijack" }]
      }],
      transitions: []
    },
    { id: "urn:state:sib-surface", type: "Surface", graphNode: "urn:state:sib" },
    { id: "urn:state:sib-binding", type: "ObservationBinding", observeSurface: "urn:state:sib-surface", observationEvent: "urn:observation-event:presence", expectedMatchCount: 1, locators: ["urn:state:sib-loc"] },
    { id: "urn:state:sib-loc", type: "AccessibleLocator", role: "region" },
    { id: "urn:cond:hijack", type: "Condition" }
  );
  const model = buildUjgModel(await loadUjgDocumentGraph(doc as unknown as UjgDocument));
  const kernel = createKernel(model);
  const openCfg = kernel.open({ entry: "urn:entry:app" });
  const invoke = kernel.permittedMoves(openCfg).find((item) => item.edge === "urn:inv:open-share")!;
  const during = kernel.apply(openCfg, invoke);
  const hijack = kernel.candidates(during).find((item) => item.edge === "urn:ct:hijack")!;
  assert.equal(hijack.supported, false);
  assert.match(hijack.reason!, /leaving suspended source .* while invocation urn:inv:open-share/);

  // Forged Step switch on the invocation-return move is rejected by Scenario replay.
  const close = kernel.permittedMoves(during).find((item) => item.edge === "urn:t:close")!;
  const visitor: SessionKey = { personaId: "urn:persona:visitor", touchpointId: "urn:touchpoint:web" };
  const auth = scenarioAuthority(model, "urn:scenario:share", { conditions: { "urn:cond:hijack": false } });
  const shareProv = {
    scenarioId: "urn:scenario:share", phaseId: "urn:scenario:share",
    scenarioPath: ["urn:step:share"], stepId: "urn:step:share", effectiveConditions: [] as string[]
  };
  assert.throws(
    () => replay(model, { name: "scenario" }, [{
      name: "urn:scenario:share",
      steps: [
        { open: { entry: "urn:entry:app", session: visitor }, provenance: shareProv },
        { move: candidateRef(invoke), session: visitor, provenance: shareProv },
        { move: candidateRef(close), session: visitor, provenance: { ...shareProv, stepId: "urn:step:forged" } }
      ]
    }], kernel, auth),
    unsupported(/move cannot change Scenario Step authority/)
  );
});

// ---------------------------------------------------------------------------
// 11. Code review regressions: stale Step authority, active subject scope,
//     unevaluated-vs-conflicted coverage, and replay conflict alignment
// ---------------------------------------------------------------------------

test("P1 regression: Scenario replay rejects a movement in an earlier session under stale Scenario Step authority", async () => {
  const doc = await readExecutable("alice-bob-alice.yamlld");
  doc["@context"] = [...(doc["@context"] as string[]), "https://ujg.specs.openuji.org/ed/ns/condition.context.jsonld"];
  const aliceFirst = doc.nodes.find((n) => n.id === "urn:j:alice-first")!;
  (aliceFirst.transitions as Json[])[0]!.condition = "urn:cond:alice-ready";
  doc.nodes.push({ id: "urn:cond:alice-ready", type: "Condition" });
  doc.nodes.find((n) => n.id === "urn:step:alice-1")!.conditions = ["urn:cond:alice-ready"];

  const model = buildUjgModel(await loadUjgDocumentGraph(doc as unknown as UjgDocument));
  const kernel = createKernel(model);
  const auth = scenarioAuthority(model, "urn:scenario:handover");
  const alice: SessionKey = { personaId: "urn:p:alice", touchpointId: "urn:tp:alice" };
  const bob: SessionKey = { personaId: "urn:p:bob", touchpointId: "urn:tp:bob" };
  const alice1Prov = {
    scenarioId: "urn:scenario:handover", phaseId: "urn:scenario:handover",
    scenarioPath: ["urn:step:alice-1"], stepId: "urn:step:alice-1",
    effectiveConditions: ["urn:cond:alice-ready"]
  };
  const bob1Prov = {
    scenarioId: "urn:scenario:handover", phaseId: "urn:scenario:handover",
    scenarioPath: ["urn:step:bob-1"], stepId: "urn:step:bob-1",
    effectiveConditions: [] as string[]
  };
  const aliceCfg = kernel.open({ entry: "urn:e:alice" });
  const aliceMove = kernel.permittedMoves(aliceCfg).find((item) => item.edge === "urn:t:alice-done")!;

  // Open Alice Step 1, advance Scenario to Bob Step 2, then propose a structurally valid guarded move in Alice's session
  // using Alice's own internally-consistent Step 1 provenance and Conditions -> must be rejected as inactive Step.
  assert.throws(
    () => replay(model, { name: "scenario" }, [{
      name: "urn:scenario:handover",
      steps: [
        { open: { entry: "urn:e:alice", session: alice }, provenance: alice1Prov },
        { open: { entry: "urn:e:bob", session: bob }, provenance: bob1Prov },
        { move: candidateRef(aliceMove), session: alice, provenance: alice1Prov }
      ]
    }], kernel, auth),
    unsupported(/moves urn:t:alice-done under an inactive Scenario Step/)
  );
});

test("P1 regression: Scenario replay enforces active subject scope for optional moves while extensions keep the wider frame", async () => {
  const doc: Document = {
    "@context": [
      "https://ujg.specs.openuji.org/ed/ns/core.context.jsonld",
      "https://ujg.specs.openuji.org/ed/ns/graph.context.jsonld",
      "https://ujg.specs.openuji.org/ed/ns/scenario.context.jsonld",
      "https://ujg.specs.openuji.org/ed/ns/condition.context.jsonld",
      "https://ujg.specs.openuji.org/ed/ns/surface.context.jsonld",
      "https://ujg.specs.openuji.org/ed/ns/observability.context.jsonld",
      "https://ujg.specs.openuji.org/ed/ns/entry-binding.context.jsonld"
    ],
    id: "urn:doc:scope-check",
    type: "UJGDocument",
    nodes: [
      {
        id: "urn:j:app", type: "Journey", defaultEntry: "urn:e:app",
        entries: [{ id: "urn:e:app", type: "JourneyEntry", state: "urn:s:outer" }],
        states: [{ id: "urn:s:outer", type: "CompositeState", label: "Outer", subjourneys: ["urn:j:inner-host", "urn:j:outside"] }],
        transitions: []
      },
      {
        id: "urn:j:inner-host", type: "Journey", defaultEntry: "urn:e:inner-host",
        entries: [{ id: "urn:e:inner-host", type: "JourneyEntry", state: "urn:s:inner" }],
        states: [{ id: "urn:s:inner", type: "CompositeState", label: "Inner", subjourneys: ["urn:j:inner"] }],
        transitions: []
      },
      {
        id: "urn:j:inner", type: "Journey", defaultEntry: "urn:e:inner",
        entries: [{ id: "urn:e:inner", type: "JourneyEntry", state: "urn:s:in-0" }],
        states: [{ id: "urn:s:in-0", type: "State" }],
        transitions: []
      },
      {
        id: "urn:j:outside", type: "Journey", defaultEntry: "urn:e:outside",
        entries: [{ id: "urn:e:outside", type: "JourneyEntry", state: "urn:s:out-0" }],
        states: [{ id: "urn:s:out-0", type: "State" }, { id: "urn:s:out-1", type: "State" }],
        transitions: [{ id: "urn:t:outside-move", type: "Transition", from: "urn:s:out-0", to: "urn:s:out-1", command: "urn:c:out", condition: "urn:cond:allow" }]
      },
      { id: "urn:c:out", type: "Command" },
      { id: "urn:cond:allow", type: "Condition" },
      { id: "urn:scenario:inner-only", type: "Scenario" },
      { id: "urn:step:inner-only", type: "Step", scenario: "urn:scenario:inner-only", subject: "urn:s:inner", conditions: ["urn:cond:allow"] },
      { id: "urn:tp:web", type: "Touchpoint", journeys: ["urn:j:app"] },
      { id: "urn:p:user", type: "Persona", touchpoints: ["urn:tp:web"] },
      { id: "urn:observation-event:presence", type: "ObservationEvent" },
      { id: "urn:ev:activate", type: "ObservationEvent" },
      { id: "urn:loc:any", type: "AccessibleLocator", role: "region" },
      { id: "urn:loc:btn", type: "AccessibleLocator", role: "button" },
      ...["urn:s:in-0", "urn:s:out-0", "urn:s:out-1"].flatMap((id) => [
        { id: `${id}-surf`, type: "Surface", graphNode: id },
        { id: `${id}-bind`, type: "ObservationBinding", observeSurface: `${id}-surf`, observationEvent: "urn:observation-event:presence", expectedMatchCount: 1, locators: ["urn:loc:any"] }
      ]),
      { id: "urn:c:out-surf", type: "Surface", graphNode: "urn:c:out" },
      { id: "urn:c:out-bind", type: "ObservationBinding", observeSurface: "urn:c:out-surf", observationEvent: "urn:ev:activate", expectedMatchCount: 1, locators: ["urn:loc:btn"] }
    ]
  };
  const model = buildUjgModel(await loadUjgDocumentGraph(doc as unknown as UjgDocument));
  const kernel = createKernel(model);
  const auth = scenarioAuthority(model, "urn:scenario:inner-only");
  const session: SessionKey = { personaId: "urn:p:user", touchpointId: "urn:tp:web" };
  const openRef = { entry: "urn:e:app", session };
  const cfg = kernel.open(openRef);
  const outsideMove = kernel.permittedMoves(cfg).find((item) => item.edge === "urn:t:outside-move")!;
  const stepProv = {
    scenarioId: "urn:scenario:inner-only", phaseId: "urn:scenario:inner-only",
    scenarioPath: ["urn:step:inner-only"], stepId: "urn:step:inner-only",
    effectiveConditions: ["urn:cond:allow"]
  };

  // Scenario replay rejects an optional move outside the active subject urn:s:inner even when its guard is intended.
  assert.throws(
    () => replay(model, { name: "scenario" }, [{
      name: "urn:scenario:inner-only",
      steps: [
        { open: openRef, provenance: stepProv },
        { move: candidateRef(outsideMove), session, provenance: stepProv }
      ]
    }], kernel, auth),
    unsupported(/urn:t:outside-move at o\d+ is outside the active Scenario subject urn:s:inner/)
  );

  // Extension replay retains the wider active frame and accepts the same structural guarded movement.
  const extPlan = await compileDoc(doc, followEdges(openRef, ["urn:t:outside-move"]));
  assert.deepEqual(movesOf(extPlan), ["urn:t:outside-move"]);
});

test("P2 regression: scopeLeftBy distinguishes unevaluated outside-scope candidates from explicitly conflicted candidates", async () => {
  const model = buildUjgModel(await loadUjgDocumentGraph(new URL("conditional-multichild.yamlld", executable)));
  const kernel = createKernel(model);
  const before = kernel.open({ entry: `${multiBase}app-entry` });
  const navMove = kernel.permittedMoves(before).find((item) => item.edge === `${multiBase}ct-open-editor`)!;
  const moved = resolveMove(model, navMove, before, kernel.apply(before, navMove));
  const offered = kernel.candidates(before);
  const permitted = kernel.permittedMoves(before);
  const draftAuto = offered.find((item) => item.edge === `${multiBase}draft-auto`)!;

  // 1. Permitted candidate outside evaluated eligibility collection -> structural status ("available"), NEVER "conflicted".
  const unevaluated = evaluateEligibility([], { intended: [], assumptions: {} });
  const permittedKeys = new Set(permitted.map(candidateKey));
  const leftUnevaluated = scopeLeftBy(moved, offered, {
    permittedKeys,
    eligibility: unevaluated
  });
  assert.equal(leftUnevaluated.length, 1);
  assert.equal(leftUnevaluated[0]!.edge, draftAuto.edge);
  assert.equal(leftUnevaluated[0]!.reason, "its scope was left (available)");

  // 2. Candidate explicitly classified as conflicted -> reported as "conflicted".
  const conflictedEval = evaluateEligibility([draftAuto], {
    intended: [`${multiBase}auto-save`],
    assumptions: { [`${multiBase}auto-save`]: false }
  });
  assert.equal(conflictedEval.conflicted.length, 1);
  const leftConflicted = scopeLeftBy(moved, offered, {
    permittedKeys,
    eligibility: conflictedEval
  });
  assert.equal(leftConflicted.length, 1);
  assert.equal(leftConflicted[0]!.reason, "its scope was left (conflicted)");
});

test("P2 regression: Scenario replay rejects Condition conflicts anywhere in the active subject, both on moves and at quiescence", async () => {
  const doc = await readExecutable("conditional-multichild.yamlld");
  // Give #workspace-step BOTH #want-editor and #want-preview (conflicting #nav-set), while #draft-auto is eligible via #auto-save.
  const step = doc.nodes.find((n) => n.id === "#workspace-step")!;
  step.conditions = ["#want-editor", "#want-preview", "#auto-save"];

  const model = buildUjgModel(await loadUjgDocumentGraph(doc as unknown as UjgDocument));
  const kernel = createKernel(model);
  const auth = scenarioAuthority(model, `${multiBase}edit-and-save`, {
    conditions: { [`${multiBase}sync-enabled`]: false }
  });
  const session: SessionKey = { personaId: `${multiBase}editor-user`, touchpointId: `${multiBase}web` };
  const openRef = { entry: `${multiBase}app-entry`, session };
  const cfg = kernel.open(openRef);
  const draftMove = kernel.permittedMoves(cfg).find((item) => item.edge === `${multiBase}draft-auto`)!;
  const stepProv = {
    scenarioId: `${multiBase}edit-and-save`, phaseId: `${multiBase}edit-and-save`,
    scenarioPath: [`${multiBase}workspace-step`], stepId: `${multiBase}workspace-step`,
    effectiveConditions: [`${multiBase}auto-save`, `${multiBase}want-editor`, `${multiBase}want-preview`]
  };

  // Handcrafted proposal taking eligible #draft-auto while sibling #nav has conflicted #nav-set -> rejected by replay.
  assert.throws(
    () => replay(model, { name: "scenario" }, [{
      name: `${multiBase}edit-and-save`,
      steps: [
        { open: openRef, provenance: stepProv },
        { move: candidateRef(draftMove), session, provenance: stepProv }
      ]
    }], kernel, auth),
    unsupported(/Condition set .*#nav-set has multiple intended transitions/)
  );

  // Handcrafted proposal stopping quiescently with conflicted #nav-set inside active subject -> also rejected by replay.
  assert.throws(
    () => replay(model, { name: "scenario" }, [{
      name: `${multiBase}edit-and-save`,
      steps: [{ open: openRef, provenance: stepProv }]
    }], kernel, auth),
    unsupported(/Condition set .*#nav-set has multiple intended transitions/)
  );

  // Extension resolver proposing #draft-auto on the same Graph without Scenario authority replays cleanly.
  const extPlan = await compileDoc(doc, followEdges(openRef, [`${multiBase}draft-auto`]));
  assert.deepEqual(movesOf(extPlan), [`${multiBase}draft-auto`]);
});

test("the resolver and Scenario replay reject an ambiguous required continuation with the same diagnostic", async () => {
  const doc = await readExecutable("conditional-multichild.yamlld");
  doc.nodes = doc.nodes.filter((node) => node.id !== "#cont-set");
  const assumptions: ConditionAssumptions = {
    conditions: { [`${multiBase}auto-save`]: false, [`${multiBase}sync-enabled`]: false, [`${multiBase}route-alt`]: true }
  };
  const ambiguous = /ambiguous eligible required exit continuation: .*#cont-alt, .*#cont-ok/;
  await assert.rejects(compileDoc(doc, { conditionAssumptions: assumptions }), unsupported(ambiguous));

  // A handcrafted proposal taking #cont-ok after #main reaches #main-done meets the same rule in replay.
  const model = buildUjgModel(await loadUjgDocumentGraph(doc as unknown as UjgDocument));
  const kernel = createKernel(model);
  const session: SessionKey = { personaId: `${multiBase}editor-user`, touchpointId: `${multiBase}web` };
  const openRef = { entry: `${multiBase}app-entry`, session };
  const stepProv = {
    scenarioId: `${multiBase}edit-and-save`, phaseId: `${multiBase}edit-and-save`,
    scenarioPath: [`${multiBase}workspace-step`], stepId: `${multiBase}workspace-step`,
    effectiveConditions: [`${multiBase}route-ok`, `${multiBase}save-ok`, `${multiBase}want-editor`]
  };
  let configuration = kernel.open(openRef);
  const moves: ProposedStep[] = [];
  for (const edge of ["ct-open-editor", "finish-ok", "cont-ok"]) {
    const candidate = kernel.permittedMoves(configuration).find((item) => item.edge === `${multiBase}${edge}`)!;
    moves.push({ move: candidateRef(candidate), session, provenance: stepProv });
    configuration = kernel.apply(configuration, candidate);
  }
  assert.throws(
    () => replay(model, { name: "scenario" }, [{
      name: `${multiBase}edit-and-save`,
      steps: [{ open: openRef, provenance: stepProv }, ...moves]
    }], kernel, scenarioAuthority(model, `${multiBase}edit-and-save`, assumptions)),
    unsupported(ambiguous)
  );
});
