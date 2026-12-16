import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { ResolvedTransitionMaterialization } from "@journey-mesh/execution-model";
import {
  authorizeContinuation,
  declaredMovementModalities,
  planTransitionProblem,
  routedExecutor,
  runJourney,
  TransitionAttemptError,
  withJourneySession,
  type Continuation,
  type InputModalityDecision,
  type JourneyExecutor,
  type JourneyExecutorSession,
  type JourneyPlanOperation,
  type JourneyProgressEvent,
  type RequiredMovement,
  type RunJourneyOptions,
  type StatePlanOperation,
  type TransitionInputInteraction,
  type TransitionPlanOperation
} from "../src/index.js";

const keyboard = { id: "keyboard" }, pointer = { id: "pointer" };
const menu = { id: "menu", type: "State" as const }, dialog = { id: "dialog", type: "State" as const };
const base = { actorId: "actor", touchpointId: "web", entry: { id: "entry", stateId: menu.id } };
const locator = (id: string) => ({ id, role: "menuitem", features: [], contexts: [] });
const pointAt = { id: "operability:pointAt", type: "move" as const };
const nextItem = { id: "operability:nextItem", type: "focus" as const };

const canonical = { id: "canonical", transitionId: "rename", modality: keyboard, startLocator: locator("open"), steps: [{ id: "next", kind: "move" as const, moveKind: nextItem }] };
const byPointer = { id: "by-pointer", label: "Rename, by pointer", transitionId: "rename", modality: pointer, steps: [{ id: "point", kind: "move" as const, moveKind: pointAt, locator: locator("rename") }] };
const byShortWalk = { ...canonical, id: "by-short-walk" };
const withoutStart = { id: "without-start", transitionId: "rename", modality: keyboard, steps: canonical.steps };
const everyFallback = [byPointer, byShortWalk, withoutStart];

const state = (id: string, vertex: typeof menu): StatePlanOperation => ({
  ...base, id, sequence: 0, kind: "state", state: vertex, surface: { id: "surface" }, target: { bindings: [], expectedMatchCount: 1, observation: { stateId: vertex.id, surfaceId: "surface", expectedMatchCount: 1, bindings: [] } }
});
const rename = (interaction: Partial<TransitionInputInteraction> = {}): TransitionPlanOperation => ({
  ...base, id: "rename", sequence: 1, kind: "transition", transition: { id: "rename", from: menu.id, to: dialog.id }, from: menu, to: dialog, effects: [],
  interaction: { kind: "input", requiredInputModalityProfiles: [], materializations: [canonical], fallbacks: everyFallback, ...interaction }
});
const effect = { id: "renamed", producedRefs: [], consumedRefs: [], produced: [], consumed: [] };

const unchanged = (message = "focus did not move") => new TransitionAttemptError(new Error(message), { kind: "observed-unchanged" });
const uncertain = (reason: string) => new TransitionAttemptError(new Error("it failed"), { kind: "uncertain", reason });

const scriptedEstablishesStart: JourneyExecutor["establishesStart"] = (_op, { startLocator, steps }) =>
  startLocator !== undefined || (steps[0]?.moveKind?.id === "operability:pointAt" && steps[0]?.locator !== undefined);

const requiredMovement = (profiles: TransitionInputInteraction["requiredInputModalityProfiles"] = []): RequiredMovement => ({
  ...base, id: "rename", sequence: 1, kind: "required-movement",
  transition: { id: "rename", from: menu.id, to: dialog.id }, from: menu, to: dialog, effects: [],
  requiredInputModalityProfiles: profiles, sourceStates: [menu.id]
});

type Scripted = Readonly<{
  /** How an attempt ends, by materialization. Absent: it succeeds. */
  attempts?: Readonly<Record<string, Error>>;
  fallbacks?: readonly ResolvedTransitionMaterialization[] | readonly { id: string }[];
  operations?: readonly JourneyPlanOperation[];
  session?: Partial<JourneyExecutorSession>;
  environment?: RunJourneyOptions["environment"];
  establishesStart?: JourneyExecutor["establishesStart"] | null;
}>;

async function run({ attempts = { canonical: unchanged() }, fallbacks = [byPointer], operations = [state("menu", menu), rename(), state("dialog", dialog)], session = {}, environment, establishesStart = scriptedEstablishesStart }: Scripted = {}) {
  const log: string[] = [], decisions: InputModalityDecision[] = [], events: JourneyProgressEvent[] = [];
  const result = await runJourney({
    plan: { id: "plan", operations }, environment, progress: [{ publish: (event) => { events.push(event); } }],
    inputModes: [{ id: "mode", selectInputModality: () => ({ inputModeId: "mode", modality: keyboard, materialization: canonical, fallbacks } as unknown as InputModalityDecision) }],
    executor: {
      name: "scripted",
      ...(establishesStart ? { establishesStart } : {}),
      createSession: () => ({
        start() {}, openEntry() {}, recordControlFlow() {},
        assertState: (operation) => { log.push(`assert ${operation.id}`); },
        confirmState: (operation) => { log.push(`confirm ${operation.id}`); },
        performTransition(_operation, decision) {
          decisions.push(decision!);
          const id = decision!.materialization!.id;
          log.push(`perform ${id}`);
          if (attempts[id]) throw attempts[id];
        },
        ...session
      })
    }
  });
  const evidence = result.evidence.executions[0]!.operations.find(({ operationKind }) => operationKind === "transition");
  return { result, evidence, log, decisions, events };
}

test("after an attempt that observed no change the journey goes on with a fallback, and the transition stays failed", async () => {
  const { result, evidence, log, events } = await run();
  assert.deepEqual(log, ["assert menu", "perform canonical", "confirm menu", "perform by-pointer", "assert dialog"]);
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0]!.message, "focus did not move");
  assert.equal(evidence?.outcome.kind, "failed");
  assert.equal(evidence?.continuedWith, "by-pointer");
  assert.equal(evidence?.notContinued, undefined);
  assert.deepEqual(result.evidence.executions[0]!.operations.map(({ operationId, outcome }) => [operationId, outcome.kind]), [["menu", "passed"], ["rename", "failed"], ["dialog", "passed"]]);
  const failed = events.find((event) => event.type === "operation-failed");
  assert.equal(failed?.type === "operation-failed" && failed.continuedWith, "by-pointer");
});

test("nothing runs after an attempt that may have changed the application, with and without modeled effects", async () => {
  for (const effects of [[], [effect]]) {
    for (const [failure, reason] of [
      [uncertain("an activation was sent"), "the application may have changed: an activation was sent"],
      [new Error("no report"), "the application may have changed: the executor reported nothing about the attempt"],
      [Object.assign(new Error("a malformed report"), { attempt: "observed-unchanged" }), "the application may have changed: the executor reported nothing about the attempt"]
    ] as const) {
      const { evidence, log } = await run({
        attempts: { canonical: failure }, environment: { verifyEffect() {} },
        operations: [state("menu", menu), { ...rename(), effects }, state("dialog", dialog)]
      });
      assert.deepEqual(log, ["assert menu", "perform canonical"]);
      assert.equal(evidence?.notContinued, reason);
      assert.equal(evidence?.continuedWith, undefined);
    }
  }
});

test("a step that was sent but did not lead to the destination is never repeated", async () => {
  const { result, log } = await run({ attempts: {}, session: { assertState(operation) { if (operation.id === "dialog") throw unchanged("the dialog did not appear"); } } });
  assert.deepEqual(log, ["perform canonical"]);
  assert.equal(result.errors[0]!.message, "the dialog did not appear");
});

test("an effect that does not verify stops the journey, after the canonical way and after a fallback", async () => {
  const operations = [state("menu", menu), { ...rename(), effects: [effect] }, state("dialog", dialog)];
  const environment = { verifyEffect() { throw new Error("not renamed"); } };
  const direct = await run({ attempts: {}, operations, environment });
  assert.deepEqual(direct.log, ["assert menu", "perform canonical"]);
  const continued = await run({ operations, environment });
  assert.deepEqual(continued.log, ["assert menu", "perform canonical", "confirm menu", "perform by-pointer"]);
  assert.match(continued.evidence?.notContinued ?? "", /^by-pointer failed: not renamed; no other fallback is prepared$/);
  const verified: unknown[] = [];
  await run({ operations, environment: { verifyEffect: ({ decision }) => { verified.push(decision?.materialization?.id); } } });
  assert.deepEqual(verified, ["by-pointer"], "effects are verified once, for the way that took the transition");
});

test("the source State must be confirmed again, without a second observation", async () => {
  for (const [scripted, reason] of [
    [{ session: { confirmState: undefined } }, /the source State was not confirmed again: the executor cannot confirm a State again/],
    [{ session: { confirmState() { throw new Error("0 of 1 objects match"); } } }, /not confirmed again: 0 of 1 objects match/],
    [{ operations: [rename(), state("dialog", dialog)] }, /not confirmed again: no State was asserted since the movement before it/]
  ] as const) {
    const { evidence, log } = await run(scripted);
    assert.match(evidence?.notContinued ?? "", reason);
    assert.ok(!log.includes("perform by-pointer"));
  }
  const header = state("header", menu);
  const retained = await run({ operations: [state("menu", menu), header, rename(), state("dialog", dialog)] });
  assert.deepEqual(retained.log.slice(3), ["confirm menu", "confirm header", "perform by-pointer", "assert dialog"], "every State asserted since the last movement");
});

test("a fallback without a start that can be checked is passed over", async () => {
  const { evidence } = await run({ fallbacks: [withoutStart] });
  assert.equal(evidence?.notContinued, "without-start names no start that can be checked; no other fallback is prepared");
  const next = await run({ fallbacks: [withoutStart, byShortWalk] });
  assert.equal(next.evidence?.continuedWith, "by-short-walk");
});

test("the same conditions hold between two fallbacks, and each attempt knows what is left", async () => {
  const { evidence, decisions, log } = await run({ fallbacks: [byShortWalk, byPointer], attempts: { canonical: unchanged(), "by-short-walk": unchanged("still there") } });
  assert.equal(evidence?.continuedWith, "by-pointer");
  assert.deepEqual(log.slice(1, -1), ["perform canonical", "confirm menu", "perform by-short-walk", "confirm menu", "perform by-pointer"]);
  assert.deepEqual(decisions.map(({ fallbacks }) => fallbacks?.map(({ id }) => id)), [["by-short-walk", "by-pointer"], ["by-pointer"], []]);
  const stopped = await run({ fallbacks: [byShortWalk, byPointer], attempts: { canonical: unchanged(), "by-short-walk": uncertain("an activation was sent") } });
  assert.deepEqual(stopped.log.slice(1), ["perform canonical", "confirm menu", "perform by-short-walk"]);
  assert.equal(stopped.evidence?.notContinued, "by-short-walk failed: it failed; the application may have changed: an activation was sent");
});

test("the first failure stays the outcome when the journey fails again later", async () => {
  const { result } = await run({ session: { assertState(operation) { if (operation.id === "dialog") throw new Error("the dialog is empty"); } } });
  assert.deepEqual(result.errors.map(({ message }) => message), ["focus did not move"]);
  assert.deepEqual(result.evidence.executions[0]!.operations.map(({ outcome }) => outcome.kind), ["passed", "failed", "failed"]);
});

test("a run continues only with what the selector offers, the transition declares and its profiles allow", async () => {
  const none = await run({ fallbacks: [] });
  assert.deepEqual(none.log, ["assert menu", "perform canonical"]);
  assert.equal(none.evidence?.notContinued, undefined, "nothing was prepared to continue with");
  assert.match((await run({ fallbacks: [{ id: "invented" }] })).result.errors[0]!.message, /the selector chose fallback invented, which the transition does not declare/);
  const keyboardOnly = rename({ requiredInputModalityProfiles: [{ id: "profile", modalities: [keyboard] }] });
  const selectInputModality = () => ({ inputModeId: "mode", modality: keyboard, inputModalityProfile: { id: "profile", modalities: [keyboard] }, materialization: canonical, fallbacks: [byPointer] });
  const executor: JourneyExecutor = { name: "unused", createSession: () => ({ start() {}, openEntry() {}, assertState() {}, performTransition() { throw unchanged(); }, recordControlFlow() {} }) };
  const refused = await runJourney({ plan: { id: "plan", operations: [keyboardOnly] }, executor, inputModes: [{ id: "mode", selectInputModality }] });
  assert.match(refused.errors[0]!.message, /the selector chose fallback by-pointer, but no required InputModalityProfile allows pointer/);
});

test("a plan with malformed fallbacks never starts", () => {
  const problem = (interaction: object) => planTransitionProblem({ operations: [rename(interaction)] });
  assert.equal(problem({}), undefined);
  assert.match(problem({ fallbacks: {} })!, /has fallbacks that are not a list/);
  assert.match(problem({ fallbacks: [canonical] })!, /declares TransitionMaterialization canonical twice/);
  assert.match(problem({ materializations: [], requiredInputModalityProfiles: [{ id: "profile", modalities: [keyboard] }] })!, /declares fallbacks without a TransitionMaterialization/);
});

test("a session needs no plan when its routed executor is given its children", async () => {
  const log: string[] = [];
  const child = (name: string): JourneyExecutor => ({
    name, createSession: () => ({
      start() { log.push(`start ${name}`); }, openEntry() {}, assertState() { log.push(`assert in ${name}`); }, performTransition() {}, recordControlFlow() {}, close() { log.push(`close ${name}`); }
    })
  });
  const web = child("web");
  const context = { runId: "run", executionId: "execution", inputMode: { id: "mode" } };
  const work = async (session: { run(operation: JourneyPlanOperation): Promise<void> }) => {
    await session.run(state("menu", menu));
    return { outcome: { kind: "passed" as const }, movements: 1 };
  };
  const settled = await withJourneySession({ executor: routedExecutor(() => web, [web]), context }, work);
  assert.deepEqual(log, ["start web", "assert in web", "close web"]);
  assert.deepEqual([settled.value?.movements, settled.outcome.kind, settled.resourceDisposition.kind], [1, "passed", "released"]);
  const unnamed = await withJourneySession({ executor: routedExecutor(() => web), context }, work);
  assert.match(unnamed.outcome.kind === "failed" ? unnamed.outcome.error.message : "", /without a plan must be given its children/);
  assert.equal(unnamed.value, undefined);
});

test("authorizeContinuation enforces observed-unchanged evidence and source confirmation", async () => {
  let confirmed = 0;
  const confirmOk = async () => { confirmed++; };
  assert.deepEqual(await authorizeContinuation(unchanged(), confirmOk), { kind: "authorized" });
  assert.equal(confirmed, 1);

  assert.deepEqual(await authorizeContinuation(uncertain("activation sent"), confirmOk), {
    kind: "refused", reason: "the application may have changed: activation sent"
  });
  assert.equal(confirmed, 1, "uncertain attempt is refused before confirming the source State");

  assert.deepEqual(await authorizeContinuation(new Error("no report"), confirmOk), {
    kind: "refused", reason: "the application may have changed: the executor reported nothing about the attempt"
  });
  assert.equal(confirmed, 1);

  assert.deepEqual(await authorizeContinuation(unchanged(), async () => { throw new Error("menu gone"); }), {
    kind: "refused", reason: "the source State was not confirmed again: menu gone"
  });
});

test("session continuation distinguishes refusal from absence of a prepared fallback", async () => {
  const probe = async (options: Readonly<{
    fallbacks?: readonly (typeof everyFallback[number])[];
    failure?: Error;
    assertMenu?: boolean;
    confirmState?: JourneyExecutorSession["confirmState"];
    performFallback?: () => void;
  }>) => {
    const log: string[] = [];
    const executor: JourneyExecutor = {
      name: "probe",
      establishesStart: scriptedEstablishesStart,
      createSession: () => ({
        start() {}, openEntry() {}, recordControlFlow() {},
        assertState: (op) => { log.push(`assert ${op.id}`); },
        ...(options.confirmState === undefined ? { confirmState: (op) => { log.push(`confirm ${op.id}`); } } : options.confirmState ? { confirmState: options.confirmState } : {}),
        performTransition(_op, decision) { log.push(`perform ${decision?.materialization?.id}`); options.performFallback?.(); }
      })
    };
    const decision = { inputModeId: "mode", modality: keyboard, materialization: canonical, fallbacks: options.fallbacks ?? [] } as InputModalityDecision;
    let continuation!: Continuation;
    let authorization!: Awaited<ReturnType<typeof authorizeContinuation>>;
    await withJourneySession({ executor, context: { runId: "r", executionId: "e", inputMode: { id: "mode" } } }, async (session) => {
      if (options.assertMenu !== false) await session.run(state("menu", menu));
      continuation = await session.continueWith(rename(), decision, options.failure ?? unchanged());
      authorization = await session.authorizeContinuation(continuation.kind === "continued" ? unchanged() : continuation.failure);
      return { outcome: { kind: "passed" as const } };
    });
    return { continuation, authorization, log };
  };

  // Empty fallbacks: exhausted (legitimate absence), then authorizeContinuation enforces source confirmation.
  const emptyConfirmed = await probe({ fallbacks: [] });
  assert.equal(emptyConfirmed.continuation.kind, "exhausted");
  assert.deepEqual(emptyConfirmed.authorization, { kind: "authorized" });
  assert.deepEqual(emptyConfirmed.log, ["assert menu", "confirm menu"]);

  const emptyUnconfirmed = await probe({ fallbacks: [], confirmState: () => { throw new Error("source missing"); } });
  assert.equal(emptyUnconfirmed.continuation.kind, "exhausted");
  assert.deepEqual(emptyUnconfirmed.authorization, { kind: "refused", reason: "the source State was not confirmed again: source missing" });

  const emptyNoState = await probe({ fallbacks: [], assertMenu: false });
  assert.equal(emptyNoState.continuation.kind, "exhausted");
  assert.equal(emptyNoState.authorization.kind, "refused");
  assert.match(emptyNoState.authorization.kind === "refused" ? emptyNoState.authorization.reason : "", /no State was asserted/);

  // Prepared fallback present + failed source confirmation -> refused directly without performing fallback.
  const refusedConfirm = await probe({ fallbacks: [byPointer], confirmState: () => { throw new Error("menu closed"); } });
  assert.equal(refusedConfirm.continuation.kind, "refused");
  assert.match(refusedConfirm.continuation.kind === "refused" ? refusedConfirm.continuation.reason : "", /the source State was not confirmed again: menu closed/);
  assert.deepEqual(refusedConfirm.log, ["assert menu"]);

  // Prepared fallback present + uncertain canonical failure -> refused directly without calling confirmState.
  const refusedUncertain = await probe({ fallbacks: [byPointer], failure: uncertain("click sent") });
  assert.equal(refusedUncertain.continuation.kind, "refused");
  assert.deepEqual(refusedUncertain.log, ["assert menu"]);

  // Prepared fallback without checkable start -> exhausted, not refused.
  const skipped = await probe({ fallbacks: [withoutStart] });
  assert.equal(skipped.continuation.kind, "exhausted");
  assert.deepEqual(skipped.authorization, { kind: "authorized" });
});

test("declaredMovementModalities enforces offered modalities and InputModalityProfile constraints", () => {
  const unconstrained = requiredMovement();
  assert.deepEqual(
    declaredMovementModalities(unconstrained, { canonical: "keyboard", fallbacks: ["keyboard", "pointer", "keyboard"] }, ["keyboard", "pointer"], "mode"),
    { canonical: "keyboard", fallbacks: ["keyboard", "pointer"] }
  );
  assert.throws(
    () => declaredMovementModalities(unconstrained, { canonical: "touch", fallbacks: [] }, ["keyboard", "pointer"], "mode"),
    /chose modality touch, which is not available to materialise/
  );
  assert.throws(
    () => declaredMovementModalities(unconstrained, { canonical: "keyboard", fallbacks: ["touch"] }, ["keyboard", "pointer"], "mode"),
    /chose fallback modality touch, which is not available to materialise/
  );

  const keyboardOnly = requiredMovement([{ id: "p-kb", modalities: [keyboard] }]);
  assert.deepEqual(
    declaredMovementModalities(keyboardOnly, { canonical: "keyboard", fallbacks: ["keyboard"] }, ["keyboard", "pointer"], "mode"),
    { canonical: "keyboard", fallbacks: ["keyboard"] }
  );
  assert.throws(
    () => declaredMovementModalities(keyboardOnly, { canonical: "pointer", fallbacks: [] }, ["keyboard", "pointer"], "mode"),
    /no required InputModalityProfile allows pointer/
  );
  assert.throws(
    () => declaredMovementModalities(keyboardOnly, { canonical: "keyboard", fallbacks: ["pointer"] }, ["keyboard", "pointer"], "mode"),
    /chose fallback modality pointer, but no required InputModalityProfile allows it/
  );

  const multi = requiredMovement([{ id: "p-both", modalities: [keyboard, pointer] }]);
  assert.throws(
    () => declaredMovementModalities(multi, { canonical: "keyboard", fallbacks: [] }, ["keyboard", "pointer"], "mode"),
    /InputModalityProfile p-both must contain exactly one modality/
  );
});

test("generic runner never infers physical start from a MoveStep locator and fails closed without establishesStart", async () => {
  const source = await readFile(new URL("../src/continuation.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /operability:|pointAt|moveKind|\.locator\b/, "continuation.ts must stay free of platform movement semantics");

  const swipeWithLocator: ResolvedTransitionMaterialization = {
    id: "swipe-with-locator", transitionId: "rename", modality: { id: "urn:openuji:input:touch" },
    steps: [{ id: "swipe", kind: "move", moveKind: { id: "urn:openuji:move:swipe-down", type: "move" }, locator: locator("list") }]
  };
  const op = rename({ fallbacks: [swipeWithLocator, byPointer] });

  // Without establishesStart, even a fallback with startLocator/pointAt/MoveStep locator is refused (fail-closed).
  const omitted = await run({ operations: [state("menu", menu), op, state("dialog", dialog)], fallbacks: [swipeWithLocator, byPointer], establishesStart: null });
  assert.equal(omitted.evidence?.continuedWith, undefined);
  assert.match(omitted.evidence?.notContinued ?? "", /swipe-with-locator names no start that can be checked/);
  assert.match(omitted.evidence?.notContinued ?? "", /by-pointer names no start that can be checked/);

  // Merely attaching a locator to a MoveStep does not authorize continuation unless the executor accepts it.
  const refusedSwipe = await run({ operations: [state("menu", menu), op, state("dialog", dialog)], fallbacks: [swipeWithLocator], establishesStart: () => false });
  assert.equal(refusedSwipe.evidence?.continuedWith, undefined);
  assert.deepEqual(refusedSwipe.log, ["assert menu", "perform canonical"]);

  // routedExecutor forwards establishesStart and defaults to false when a child omits it.
  const silentChild: JourneyExecutor = { name: "silent", createSession: () => { throw new Error("unused"); } };
  const capableChild: JourneyExecutor = { name: "capable", establishesStart: scriptedEstablishesStart, createSession: () => { throw new Error("unused"); } };
  assert.equal(routedExecutor(() => silentChild).establishesStart?.(op, byPointer), false);
  assert.equal(routedExecutor(() => capableChild).establishesStart?.(op, byPointer), true);
  assert.equal(routedExecutor(() => capableChild).establishesStart?.(op, swipeWithLocator), false);
});

test("unresolved RequiredMovement cannot enter planTransitionProblem or JourneySession.run at runtime", async () => {
  const unresolved = requiredMovement();
  assert.match(planTransitionProblem({ operations: [unresolved as unknown as JourneyPlanOperation] }) ?? "", /unresolved interaction requirement/);
  const executor: JourneyExecutor = { name: "noop", createSession: () => ({ start() {}, openEntry() {}, assertState() {}, performTransition() {}, recordControlFlow() {} }) };
  const settled = await withJourneySession({ executor, context: { runId: "r", executionId: "e", inputMode: { id: "m" } } }, async (session) => {
    await assert.rejects(session.run(unresolved as unknown as JourneyPlanOperation), /non-executable kind required-movement/);
    return { outcome: { kind: "passed" as const } };
  });
  assert.equal(settled.outcome.kind, "passed");
});
