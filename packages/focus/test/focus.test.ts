import assert from "node:assert/strict";
import test from "node:test";

import type { JourneyPlan, StatePlanOperation, TransitionPlanOperation } from "@journey-mesh/execution-model";
import type { PlaywrightTargetFocusStatus } from "@journey-mesh/executor-playwright/observation";
import { compileUjgJourneyPlan, loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "@journey-mesh/model-ujg";
import { candidateRef, type ModelView, type ProposedStep, type ResolvedPathView, type Resolver } from "@journey-mesh/model-ujg/extension";
import type { RunResult } from "@journey-mesh/runner";

import { observable, readFixture, tester, withActor } from "../../model-ujg/test/support/observable.js";
import { dialogSelect, followEdges, websiteSelect, withSelect } from "../../model-ujg/test/support/resolvers.js";

import { focusRestoreCheckKind } from "../src/index.js";
import { focusRestoreCheckProvider, journeyMeshPlugin as extensionPlugin } from "../src/extension.js";
import { focusRestoreObserver, journeyMeshPlugin as observerPlugin } from "../src/observer.js";

const dialogUrl = new URL("../../model-ujg/test/fixtures/ed/executable/dialog.yamlld", import.meta.url);
const websiteUrl = new URL("../../model-ujg/test/fixtures/ed/executable/website.yamlld", import.meta.url);
const minimalUrl = new URL("../../model-ujg/test/fixtures/ed/executable/minimal.yamlld", import.meta.url);
const nestedUrl = new URL("../../model-ujg/test/fixtures/ed/semantics/nested-invocation.yamlld", import.meta.url);

const unsupported = (message: RegExp) => (error: unknown) =>
  error instanceof UjgCompileError && error.code === "unsupported-feature" && message.test(error.message);

test("focusRestoreCheckProvider declares one check for open-and-close dialog and none without invocations", async () => {
  const plan = await compileUjgJourneyPlan(dialogUrl, {
    ...withSelect(dialogSelect),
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

  for (const [url, options] of [[websiteUrl, withSelect(websiteSelect)], [minimalUrl, {}]] as const) {
    const baseline = await compileUjgJourneyPlan(url, options);
    const checked = await compileUjgJourneyPlan(url, {
      ...options,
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

test("focusRestoreCheckProvider pairs nested and recursive returns each with the invoking move of its own stay", async () => {
  const document = withActor(observable(await readFixture(nestedUrl)), "urn:j:account") as unknown as UjgDocument;
  const edges = ["urn:inv:settings", "urn:inv:confirm", "urn:inv:again", "urn:inv:again", "urn:t:accept", "urn:t:accept", "urn:t:accept", "urn:t:save"];
  const plan = await compileUjgJourneyPlan(document, {
    ...followEdges({ entry: "urn:e:account", session: tester }, edges),
    checks: ["focus/restore"],
    checkProviders: { "focus/restore": focusRestoreCheckProvider }
  });
  const moves = plan.operations.flatMap((op, index) => (op.kind === "transition" ? [{ op, index }] : []));
  // Innermost first: both returns of the recursive edge, then Confirmation's own and Settings', to the control that invoked each.
  assert.deepEqual(plan.checks!.map((check) => check.target), [3, 2, 1, 0].map((index) => moves[index]!.op.id));
  assert.deepEqual(plan.checks!.map((check) => check.at), [4, 5, 6, 7].map((index) => plan.operations[moves[index]!.index + 1]!.id));
});

test("focusRestoreCheckProvider fails closed on an unmatched invocation return (including across reopenings or double-return)", async () => {
  const session = { personaId: "urn:persona:visitor", touchpointId: "urn:touchpoint:web" };
  const fakeModel = {
    graph: {
      entryTransitions: new Map([["urn:inv:open-share", { id: "urn:inv:open-share", kind: "invoking", label: "Open" }]]),
      transitions: new Map([["urn:t:close", { id: "urn:t:close", label: "Close" }]])
    }
  } as unknown as ModelView;
  const invokeMove = (overrides: Partial<ResolvedPathView["moves"][number]> = {}): ResolvedPathView["moves"][number] => ({
    ref: "m0", proposalIndex: 0, proposal: "p", sessionInstance: 1, session,
    edge: "urn:inv:open-share", source: "o2", sourceVertex: "o3", entry: "urn:entry:page", references: {}, ...overrides
  });
  const closeMove = (overrides: Partial<ResolvedPathView["moves"][number]> = {}): ResolvedPathView["moves"][number] => ({
    ref: "m1", proposalIndex: 0, proposal: "p", sessionInstance: 1, session,
    edge: "urn:t:close", source: "o4", sourceVertex: "o5", entry: "urn:entry:dialog",
    invocationReturn: { edge: "urn:inv:open-share", source: "o3", exit: "urn:exit:closed" }, references: {}, ...overrides
  });

  // Only an established loss of the resumed source drops the check; an unknown outcome keeps it.
  const resumed = (sourceCurrent?: boolean) => closeMove({ invocationReturn: { edge: "urn:inv:open-share", source: "o3", exit: "urn:exit:closed", sourceCurrent } });
  assert.deepEqual([true, false, undefined].map((current) => focusRestoreCheckProvider.checks({ moves: [invokeMove(), resumed(current)] }, fakeModel).length), [1, 0, 1]);

  const missingInvoke: ResolvedPathView = { moves: [closeMove({ ref: "m0" })] };
  const unmatchedCases: readonly Readonly<{ name: string; path: ResolvedPathView }>[] = [
    { name: "missing invoking move", path: missingInvoke },
    { name: "invoking move in earlier sessionInstance", path: { moves: [invokeMove(), closeMove({ sessionInstance: 2 })] } },
    { name: "invoking move in earlier proposalIndex with same name", path: { moves: [invokeMove({ proposal: "same" }), closeMove({ proposalIndex: 1, proposal: "same" })] } }
  ];
  for (const scenario of unmatchedCases) {
    assert.throws(() => focusRestoreCheckProvider.checks(scenario.path, fakeModel), /has no matching invoking move/, scenario.name);
  }

  // Compilation wraps a fail-closed provider failure as UjgCompileError naming the provider.
  const graph = await loadUjgDocumentGraph(dialogUrl);
  const failingProvider = { checks: () => focusRestoreCheckProvider.checks(missingInvoke, fakeModel) };
  await assert.rejects(
    compileUjgJourneyPlan(graph as unknown as UjgDocument, { ...withSelect(dialogSelect), checks: ["focus/restore"], checkProviders: { "focus/restore": failingProvider } }),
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
    from: vertex, to: vertex,
    interaction: { kind: "none" },
    observation: { surface: { id: "s" }, event: { id: "act" }, bindings: [] },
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

  // Focus elsewhere, unknown identity, missing targetFocus capability, and invalid/unresolvable targets (F2) fail closed.
  const failedCases: readonly Readonly<{
    name: string;
    plan?: JourneyPlan;
    targetFocus?: (opId: string) => Promise<PlaywrightTargetFocusStatus>;
    expected: RegExp;
  }>[] = [
    { name: "focus elsewhere", targetFocus: async () => ({ status: "not-focused", focused: 'button "Other"' }), expected: /button "Other"/ },
    { name: "unknown identity", targetFocus: async () => ({ status: "unknown", reason: "performed by a shortcut" }), expected: /performed by a shortcut/ },
    { name: "missing targetFocus capability", targetFocus: undefined, expected: /does not provide targetFocus/ },
    { name: "omitted target (F2)", plan: { id: "p", operations: [txOp, stateOp], checks: [{ id: "c1", kind: focusRestoreCheckKind, at: "op-state" }] }, targetFocus: async () => ({ status: "focused" }), expected: /explicit target transition/ },
    { name: "non-transition state target (F2)", plan: { id: "p", operations: [txOp, stateOp], checks: [{ id: "c1", kind: focusRestoreCheckKind, at: "op-state", target: "op-state" }] }, targetFocus: async () => ({ status: "focused" }), expected: /must be a transition operation, not state/ },
    { name: "missing target operation (F2)", plan: { id: "p", operations: [txOp, stateOp], checks: [{ id: "c1", kind: focusRestoreCheckKind, at: "op-state", target: "missing" }] }, targetFocus: async () => ({ status: "focused" }), expected: /was not found in the plan/ }
  ];
  for (const scenario of failedCases) {
    const out = await runCheck(scenario.plan ?? validPlan, scenario.targetFocus);
    assert.equal(out.checks![0]!.status, "failed", `${scenario.name}: expected failed status`);
    assert.match(out.checks![0]!.message!, scenario.expected, `${scenario.name}: unexpected message`);
  }

  // Plugin declarations match contract.
  const ext = await extensionPlugin.create(undefined, {} as never);
  assert.equal(ext.checks?.restore, focusRestoreCheckProvider);
  const obsSettings = await observerPlugin.parse({}, {} as never);
  assert.deepEqual([...observerPlugin.verifiedChecks!(obsSettings)], [focusRestoreCheckKind]);
});
