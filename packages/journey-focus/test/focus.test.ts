import assert from "node:assert/strict";
import test from "node:test";

import type { JourneyPlan, StatePlanOperation, TransitionPlanOperation } from "@openuji/journey-execution-model";
import type { PlaywrightTargetFocusStatus } from "@openuji/journey-executor-playwright/observation";
import { compileUjgJourneyPlan, loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "@openuji/journey-model-ujg";
import { candidateRef, type ModelView, type ProposedStep, type ResolvedPathView, type Resolver } from "@openuji/journey-model-ujg/extension";
import type { RunResult } from "@openuji/journey-runner";

import { focusRestoreCheckKind } from "../src/index.js";
import { focusRestoreCheckProvider, journeyMeshPlugin as extensionPlugin } from "../src/extension.js";
import { focusRestoreObserver, journeyMeshPlugin as observerPlugin } from "../src/observer.js";

const dialogUrl = new URL("../../journey-model-ujg/test/fixtures/ed/executable/dialog.yamlld", import.meta.url);
const websiteUrl = new URL("../../journey-model-ujg/test/fixtures/ed/executable/website.yamlld", import.meta.url);
const minimalUrl = new URL("../../journey-model-ujg/test/fixtures/ed/executable/minimal.yamlld", import.meta.url);

const unsupported = (message: RegExp) => (error: unknown) =>
  error instanceof UjgCompileError && error.code === "unsupported-feature" && message.test(error.message);

test("focusRestoreCheckProvider declares one check for open-and-close dialog and none without invocations", async () => {
  const plan = await compileUjgJourneyPlan(dialogUrl, {
    checks: ["focus/restore"],
    checkProviders: { "focus/restore": focusRestoreCheckProvider }
  });
  assert.equal(plan.checks?.length, 1);
  const check = plan.checks![0]!;
  assert.equal(check.kind, focusRestoreCheckKind);
  const invokeOp = plan.operations.find((op) => op.kind === "transition" && op.transition.id === "urn:inv:open-share")!;
  const afterCloseState = plan.operations.at(-1)!;
  assert.equal(afterCloseState.kind, "state");
  assert.equal(check.at, afterCloseState.id);
  assert.equal(check.target, invokeOp.id);
  assert.match(check.label ?? "", /Close dialog.*Open share dialog/);

  for (const url of [websiteUrl, minimalUrl]) {
    const baseline = await compileUjgJourneyPlan(url);
    const checked = await compileUjgJourneyPlan(url, {
      checks: ["focus/restore"],
      checkProviders: { "focus/restore": focusRestoreCheckProvider }
    });
    assert.deepEqual(checked, baseline);
    assert.equal("checks" in checked, false);
  }
});

test("focusRestoreCheckProvider pairs repeated invocations, session reopenings, and same-name proposals accurately", async () => {
  const session = { personaId: "urn:persona:visitor", touchpointId: "urn:touchpoint:web" };
  const open = { entry: "urn:entry:app", session };
  const multiCycleResolver: Resolver = {
    name: "multi-cycle",
    resolve({ kernel }) {
      const cycleIn = (configuration: ReturnType<typeof kernel.open>) => {
        const invoke = kernel.candidates(configuration).find((item) => item.edge === "urn:inv:open-share")!;
        const afterInvoke = kernel.apply(configuration, invoke);
        const close = kernel.candidates(afterInvoke).find((item) => item.edge === "urn:t:close")!;
        const afterClose = kernel.apply(afterInvoke, close);
        return {
          steps: [{ move: candidateRef(invoke), session }, { move: candidateRef(close), session }] as ProposedStep[],
          configuration: afterClose
        };
      };
      // Proposal 0: two back-to-back invocations from the SAME source stay, then an independent session reopen + third invocation.
      const start1 = kernel.open(open);
      const first = cycleIn(start1);
      const second = cycleIn(first.configuration);
      const third = cycleIn(kernel.open(open));
      // Proposal 1: shares the EXACT SAME proposal name as Proposal 0, reopens session and invokes again.
      const fourth = cycleIn(kernel.open(open));
      return [
        { name: "shared-name", steps: [{ open }, ...first.steps, ...second.steps, { open }, ...third.steps] },
        { name: "shared-name", steps: [{ open }, ...fourth.steps] }
      ];
    }
  };
  const plan = await compileUjgJourneyPlan(dialogUrl, {
    resolver: { use: "test/multi" },
    resolvers: { "test/multi": multiCycleResolver },
    checks: ["focus/restore"],
    checkProviders: { "focus/restore": focusRestoreCheckProvider }
  });
  assert.equal(plan.checks?.length, 4);
  const invokeOps = plan.operations.filter((op) => op.kind === "transition" && op.transition.id === "urn:inv:open-share");
  assert.equal(invokeOps.length, 4);
  assert.deepEqual(plan.checks!.map((check) => check.target), invokeOps.map((op) => op.id));
  // Each check attaches to the state immediately following its own close transition.
  const closeIndices = plan.operations.flatMap((op, index) => op.kind === "transition" && op.transition.id === "urn:t:close" ? [index] : []);
  assert.deepEqual(plan.checks!.map((check) => check.at), closeIndices.map((index) => plan.operations[index + 1]!.id));
});

test("focusRestoreCheckProvider fails closed on an unmatched invocation return (including across reopenings or double-return)", async () => {
  const session = { personaId: "urn:persona:visitor", touchpointId: "urn:touchpoint:web" };
  const fakeModel = {
    entryTransitions: new Map([["urn:inv:open-share", { id: "urn:inv:open-share", kind: "invoking", label: "Open" }]]),
    transitions: new Map([["urn:t:close", { id: "urn:t:close", label: "Close" }]])
  } as unknown as ModelView;

  // Missing invoking move altogether.
  const missingInvoke: ResolvedPathView = {
    moves: [{
      ref: "m0", proposalIndex: 0, proposal: "p", sessionInstance: 1, session,
      edge: "urn:t:close", source: "o4", sourceVertex: "o5", entry: "urn:entry:dialog",
      invocationReturn: { edge: "urn:inv:open-share", source: "o3", exit: "urn:exit:closed" }, references: {}
    }]
  };
  assert.throws(() => focusRestoreCheckProvider.checks(missingInvoke, fakeModel), /has no matching invoking move/);

  // Invoking move occurred in an earlier sessionInstance (before an independent reopen): must not cross-pair.
  const acrossReopen: ResolvedPathView = {
    moves: [
      {
        ref: "m0", proposalIndex: 0, proposal: "p", sessionInstance: 1, session,
        edge: "urn:inv:open-share", source: "o2", sourceVertex: "o3", entry: "urn:entry:page", references: {}
      },
      {
        ref: "m1", proposalIndex: 0, proposal: "p", sessionInstance: 2, session,
        edge: "urn:t:close", source: "o4", sourceVertex: "o5", entry: "urn:entry:dialog",
        invocationReturn: { edge: "urn:inv:open-share", source: "o3", exit: "urn:exit:closed" }, references: {}
      }
    ]
  };
  assert.throws(() => focusRestoreCheckProvider.checks(acrossReopen, fakeModel), /has no matching invoking move/);

  // Invoking move occurred in an earlier proposalIndex with the same proposal name: must not cross-pair.
  const acrossProposals: ResolvedPathView = {
    moves: [
      {
        ref: "m0", proposalIndex: 0, proposal: "same", sessionInstance: 1, session,
        edge: "urn:inv:open-share", source: "o2", sourceVertex: "o3", entry: "urn:entry:page", references: {}
      },
      {
        ref: "m1", proposalIndex: 1, proposal: "same", sessionInstance: 1, session,
        edge: "urn:t:close", source: "o4", sourceVertex: "o5", entry: "urn:entry:dialog",
        invocationReturn: { edge: "urn:inv:open-share", source: "o3", exit: "urn:exit:closed" }, references: {}
      }
    ]
  };
  assert.throws(() => focusRestoreCheckProvider.checks(acrossProposals, fakeModel), /has no matching invoking move/);

  // Compilation wraps a fail-closed provider failure as UjgCompileError naming the provider.
  const graph = await loadUjgDocumentGraph(dialogUrl);
  const failingProvider = { checks: () => focusRestoreCheckProvider.checks(missingInvoke, fakeModel) };
  await assert.rejects(
    compileUjgJourneyPlan(graph as unknown as UjgDocument, { checks: ["focus/restore"], checkProviders: { "focus/restore": failingProvider } }),
    unsupported(/Check provider focus\/restore:.*has no matching invoking move/)
  );
});

test("focusRestoreObserver verifies explicit transition targets exclusively via targetFocus and isolates runs/executions", async () => {
  const vertex = { id: "urn:state:page", type: "State" as const };
  const stateOp: StatePlanOperation = {
    id: "op-state", sequence: 1, kind: "state", actorId: "a", touchpointId: "web",
    entry: { id: "e", stateId: vertex.id }, state: { id: vertex.id, label: "Page" }, surface: { id: "s" },
    target: { expectedMatchCount: 1, bindings: [], observation: { stateId: vertex.id, surfaceId: "s", expectedMatchCount: 1, bindings: [] } }
  };
  const txOp: TransitionPlanOperation = {
    id: "op-invoke", sequence: 0, kind: "transition", actorId: "a", touchpointId: "web",
    entry: { id: "e", stateId: vertex.id },
    transition: { id: "urn:inv:open", label: "Share", from: vertex.id, to: vertex.id },
    from: vertex, to: vertex, surface: { id: "s" },
    activation: { transitionId: "urn:inv:open", eventId: "act", from: vertex, to: vertex, surfaceId: "s", requiredInputModalityProfiles: [], bindings: [] },
    effects: []
  };

  const runCheck = async (
    plan: JourneyPlan,
    targetFocus?: (opId: string) => Promise<PlaywrightTargetFocusStatus>,
    runId = "run-1",
    executionId = "exec-1"
  ) => {
    const observer = focusRestoreObserver();
    await observer.observeOperation!({
      stage: "state-asserted",
      execution: { runId, executionId, inputMode: { id: executionId }, plan },
      operation: stateOp,
      page: {} as never,
      locator: {} as never,
      expectedMatchCount: 1,
      ...(targetFocus ? { targetFocus } : {})
    });
    return observer.output({ runId } as RunResult);
  };

  const validPlan: JourneyPlan = {
    id: "p", operations: [txOp, stateOp],
    checks: [{ id: "c1", kind: focusRestoreCheckKind, at: "op-state", target: "op-invoke" }]
  };

  // Focused on or inside target passes.
  const passed = await runCheck(validPlan, async () => ({ status: "focused" }));
  assert.deepEqual(passed.checks, [{ checkId: "c1", executionId: "exec-1", status: "passed" }]);

  // Focus elsewhere fails with diagnostic.
  const elsewhere = await runCheck(validPlan, async () => ({ status: "not-focused", focused: 'button "Other"' }));
  assert.equal(elsewhere.checks![0]!.status, "failed");
  assert.match(elsewhere.checks![0]!.message!, /button "Other"/);

  // Unknown identity (shortcut, detached, destroyed context) fails with reason.
  const unknown = await runCheck(validPlan, async () => ({ status: "unknown", reason: "performed by a shortcut" }));
  assert.equal(unknown.checks![0]!.status, "failed");
  assert.match(unknown.checks![0]!.message!, /performed by a shortcut/);

  // Missing targetFocus capability fails closed.
  const noCapability = await runCheck(validPlan, undefined);
  assert.equal(noCapability.checks![0]!.status, "failed");
  assert.match(noCapability.checks![0]!.message!, /does not provide targetFocus/);

  // Unresolvable / non-transition targets fail closed (F2).
  const omittedTarget = await runCheck({ id: "p", operations: [txOp, stateOp], checks: [{ id: "c1", kind: focusRestoreCheckKind, at: "op-state" }] }, async () => ({ status: "focused" }));
  assert.equal(omittedTarget.checks![0]!.status, "failed");
  assert.match(omittedTarget.checks![0]!.message!, /explicit target transition/);

  const stateTarget = await runCheck({ id: "p", operations: [txOp, stateOp], checks: [{ id: "c1", kind: focusRestoreCheckKind, at: "op-state", target: "op-state" }] }, async () => ({ status: "focused" }));
  assert.equal(stateTarget.checks![0]!.status, "failed");
  assert.match(stateTarget.checks![0]!.message!, /must be a transition operation, not state/);

  const missingTarget = await runCheck({ id: "p", operations: [txOp, stateOp], checks: [{ id: "c1", kind: focusRestoreCheckKind, at: "op-state", target: "missing" }] }, async () => ({ status: "focused" }));
  assert.equal(missingTarget.checks![0]!.status, "failed");
  assert.match(missingTarget.checks![0]!.message!, /was not found in the plan/);

  // Plugin declarations match contract.
  const ext = await extensionPlugin.create(undefined, {} as never);
  assert.equal(ext.checks?.restore, focusRestoreCheckProvider);
  const obsSettings = await observerPlugin.parse({}, {} as never);
  assert.deepEqual([...observerPlugin.verifiedChecks!(obsSettings)], [focusRestoreCheckKind]);
});
