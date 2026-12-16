// AdjacentTransition: direction-specific discovery, support and lowering; State and CompositeState
// entry/departure with active nested sourceState filtering; fail-closed lowering; invocation protection; Scenario-local
// non-backtracking and cycle detection; and deliberate custom-resolver reversal.
import assert from "node:assert/strict";
import test from "node:test";

import type { TransitionPlanOperation } from "@journey-mesh/execution-model";

import { compileUjgJourneyPlan, loadUjgDocumentGraph, resolveUjgJourneyPath, UjgCompileError, type UjgDocument } from "../src/index.js";
import { type Configuration, emptyConfiguration } from "../src/graph/configuration.js";
import { observableLeaves } from "../src/graph/invocation.js";
import { activateRoot, exitJourney } from "../src/graph/scope.js";
import { createKernel } from "../src/planner/kernel.js";
import { resolveMove } from "../src/planner/walk.js";
import { instructionFor } from "../src/planner/instructions.js";
import { completeMovement, lowerStep } from "../src/lowering/lower.js";
import { buildUjgModel } from "../src/versions/ed/build.js";
import { type UjgModel } from "../src/model/model.js";
import { replay } from "../src/planner/replay.js";
import { candidateRef } from "../src/graph/candidates.js";
import { walkSubject } from "./support/resolution.js";
import { edContext } from "./ed-fixtures.js";
import { materializationsOf, movementOf, observable, performedWith, readFixture, tester, withActor, type JsonDocument } from "./support/observable.js";
import { followEdges, withSelect } from "./support/resolvers.js";

type Json = Record<string, unknown>;
type OpDirection = "ujgoperability:forward" | "ujgoperability:backward";

const adjacentPagesUrl = new URL("./fixtures/ed/executable/adjacent-pages.yamlld", import.meta.url);
const invocationSemanticsUrl = new URL("./fixtures/ed/semantics/invocation.yamlld", import.meta.url);
const movesSemanticsUrl = new URL("./fixtures/ed/semantics/moves.yamlld", import.meta.url);

const isCompileError = (code: UjgCompileError["code"], message: RegExp) => (error: unknown) =>
  error instanceof UjgCompileError && error.code === code && message.test(error.message);
const unsupported = (message: RegExp) => isCompileError("unsupported-feature", message);
const invalidDoc = (message: RegExp) => isCompileError("invalid-document", message);

const occurrence = (configuration: Configuration, journey: string) =>
  [...configuration.journeys.values()].find((item) => item.journey === journey);
const leaves = (configuration: Configuration) =>
  observableLeaves(configuration).map((item) => item.vertex).sort();

const state = (id: string): Json => ({ id, type: "State" });
const adj = (id: string, from: string, to: string): Json => ({ id, type: "AdjacentTransition", from, to });
const cmdEdge = (id: string, from: string, to: string, command = "urn:c:go", extra: Json = {}): Json =>
  ({ id, type: "Transition", from, to, command, ...extra });
const goCommand: Json = { id: "urn:c:go", type: "Command" };

const adjMat = (id: string, transition: string, direction: OpDirection, sourceState?: string): Json => ({
  id,
  type: "TransitionMaterialization",
  materializationTransition: transition,
  materializationDirection: direction,
  materializationModality: "ujgobservability:keyboard",
  ...(sourceState ? { materializationSourceState: sourceState } : {}),
  materializationSteps: [{
    id: `${id}:step`,
    type: "MoveStep",
    stepMoveKind: direction === "ujgoperability:forward" ? "ujgoperability:nextStop" : "ujgoperability:previousStop"
  }]
});

const bothDirections = (edge: string, prefix = edge): Json[] => [
  adjMat(`${prefix}:fwd`, edge, "ujgoperability:forward"),
  adjMat(`${prefix}:bwd`, edge, "ujgoperability:backward")
];

const graphDoc = (nodes: Json[], extraContexts: readonly string[] = []): JsonDocument => ({
  "@context": ["core", "graph", "observability", "operability", "scenario", ...extraContexts].map(edContext),
  id: "urn:doc:adj",
  type: "UJGDocument",
  nodes
});

const buildDoc = async (document: JsonDocument): Promise<UjgModel> =>
  buildUjgModel(await loadUjgDocumentGraph(document as unknown as UjgDocument));

const compileDoc = (document: JsonDocument, options?: Parameters<typeof compileUjgJourneyPlan>[1]) =>
  compileUjgJourneyPlan(withActor(observable(document), "urn:j:root") as unknown as UjgDocument, options);

const frameNodes = (subjourneys: readonly string[], stepConditions?: readonly string[]): Json[] => [
  {
    id: "urn:j:root", type: "Journey", defaultEntry: "urn:e:root",
    entries: [{ id: "urn:e:root", type: "JourneyEntry", state: "urn:s:frame" }],
    states: [{ id: "urn:s:frame", type: "CompositeState", label: "Frame", subjourneys: [...subjourneys] }]
  },
  { id: "urn:scenario:main", type: "Scenario" },
  {
    id: "urn:step:main", type: "Step", scenario: "urn:scenario:main", subject: "urn:s:frame",
    ...(stepConditions ? { conditions: [...stepConditions] } : {})
  }
];

/** Single-Journey fixture wrapped in a root CompositeState so Scenario compilation can enter it cleanly. */
function singleJourneyDoc(
  stateIds: readonly string[],
  transitions: Json[],
  extraNodes: Json[] = [],
  options: Readonly<{ entryState?: string; extraEntries?: Json[]; extraContexts?: readonly string[]; stepConditions?: readonly string[] }> = {}
): JsonDocument {
  const first = options.entryState ?? stateIds[0]!;
  return graphDoc([
    ...frameNodes(["urn:j:flow"], options.stepConditions),
    {
      id: "urn:j:flow", type: "Journey", defaultEntry: "urn:e:start",
      entries: [{ id: "urn:e:start", type: "JourneyEntry", state: first }, ...(options.extraEntries ?? [])],
      states: stateIds.map(state),
      transitions
    },
    ...extraNodes
  ], options.extraContexts);
}

function assertAdjacentOp(
  op: TransitionPlanOperation,
  expected: Readonly<{ transition: string; from: string; to: string; materializations: readonly (readonly [string, string])[] }>
): void {
  assert.equal(op.kind, "transition");
  assert.deepEqual([op.from.id, op.from.type, op.to.id, op.to.type], [expected.from, "State", expected.to, "State"]);
  assert.deepEqual([op.transition.id, op.transition.from, op.transition.to], [expected.transition, expected.from, expected.to]);
  assert.deepEqual(op.effects, []);
  assert.equal("observation" in op, false);
  assert.equal(op.interaction.kind, "input");
  assert.deepEqual(op.interaction.requiredInputModalityProfiles, []);
  assert.deepEqual(op.interaction.materializations.map((item) => [item.id, item.direction]), expected.materializations);
}

test("executable adjacent-pages fixture compiles forward cleanly under explicit Scenario selection and round-trips A -> B -> A", async () => {
  const plan = await compileUjgJourneyPlan(adjacentPagesUrl, withSelect([{ target: "urn:state:delivery-info" }]));
  assert.deepEqual(plan.operations.map((op) => `${op.kind} ${op.source!.references!.graphNodeId}`), [
    "state urn:state:order-summary",
    "transition urn:adjacent:summary-delivery",
    "state urn:state:delivery-info"
  ]);
  assertAdjacentOp(plan.operations[1] as TransitionPlanOperation, {
    transition: "urn:adjacent:summary-delivery",
    from: "urn:state:order-summary",
    to: "urn:state:delivery-info",
    materializations: [["urn:material:summary-to-delivery:keyboard", "operability:forward"]]
  });
  assert.deepEqual(plan.operations.map((op) => op.opensEntry), [true, false, false]);
  assert.equal("notSelected" in (plan.source?.references ?? {}), false);

  // Explicit selection also round-trips forward then backward directly under Scenario without a custom resolver.
  const scenarioRoundTrip = await compileUjgJourneyPlan(adjacentPagesUrl, withSelect([{ direction: "forward" }, { direction: "backward" }]));
  assert.deepEqual(
    scenarioRoundTrip.operations.filter((op): op is TransitionPlanOperation => op.kind === "transition").map((op) => [op.from.id, op.to.id]),
    [["urn:state:order-summary", "urn:state:delivery-info"], ["urn:state:delivery-info", "urn:state:order-summary"]]
  );

  // Custom resolver deliberately crosses forward then backward: A -> B -> A.
  const open = { entry: "urn:entry:app", session: { personaId: "urn:persona:shopper", touchpointId: "urn:touchpoint:web" } };
  const roundTrip = await compileUjgJourneyPlan(
    adjacentPagesUrl,
    followEdges(open, ["urn:adjacent:summary-delivery", "urn:adjacent:summary-delivery"])
  );
  const transitions = roundTrip.operations.filter((op): op is TransitionPlanOperation => op.kind === "transition");
  assert.equal(transitions.length, 2);
  assertAdjacentOp(transitions[0]!, {
    transition: "urn:adjacent:summary-delivery",
    from: "urn:state:order-summary",
    to: "urn:state:delivery-info",
    materializations: [["urn:material:summary-to-delivery:keyboard", "operability:forward"]]
  });
  assertAdjacentOp(transitions[1]!, {
    transition: "urn:adjacent:summary-delivery",
    from: "urn:state:delivery-info",
    to: "urn:state:order-summary",
    materializations: [["urn:material:delivery-to-summary:keyboard", "operability:backward"]]
  });
  assert.deepEqual(roundTrip.operations.map((op) => op.opensEntry), [true, false, false, false, false]);
});

test("a direction without an applicable materialization is planned, and never performed by the one of the opposite direction", async () => {
  const doc = singleJourneyDoc(
    ["urn:s:a", "urn:s:b"],
    [adj("urn:adj:ab", "urn:s:a", "urn:s:b")],
    [adjMat("urn:mat:fwd", "urn:adj:ab", "ujgoperability:forward")],
    { entryState: "urn:s:b", extraEntries: [{ id: "urn:e:a", type: "JourneyEntry", state: "urn:s:a" }] }
  );
  const kernel = createKernel(await buildDoc(doc));
  const atB = kernel.open({ entry: "urn:e:root" });
  const [backward] = kernel.candidates(atB);
  assert.equal(backward?.rule, "adjacent");
  assert.equal(backward?.direction, "backward");
  assert.equal(backward?.target, "urn:s:a");
  assert.equal(backward?.supported, true);
  assert.equal(kernel.apply(atB, backward!).journeys.get(backward!.source)!.vertex, "urn:s:a");

  // Starting at B under explicit Scenario selection resolves backward, and refuses compilation because the forward materialization does not apply.
  const toA = withSelect([{ target: "urn:s:a" }]);
  const backwardPath = await resolveUjgJourneyPath(withActor(observable(doc), "urn:j:root") as unknown as UjgDocument, toA);
  assert.deepEqual(backwardPath.steps.map((step) => step.kind), ["state", "required-movement", "state"]);
  assert.equal(movementOf(backwardPath.steps[1]!).direction, "backward");
  await assert.rejects(compileDoc(doc, toA), unsupported(/urn:adj:ab: cannot complete without materialisations/));

  // Starting at A, explicit selection crosses A -> B and stops there without automatic reversal.
  const fromA = structuredClone(doc);
  fromA.nodes.find((node) => node.id === "urn:j:flow")!.defaultEntry = "urn:e:a";
  const plan = await compileDoc(fromA, withSelect([{ target: "urn:s:b" }]));
  assert.deepEqual(plan.operations.map((op) => op.source!.references!.graphNodeId), ["urn:s:a", "urn:adj:ab", "urn:s:b"]);
  assert.deepEqual(performedWith(plan, "urn:adj:ab"), [["urn:mat:fwd"], []]);
});

test("malformed and incomplete lowering instructions are rejected", async () => {
  const doc = withActor(observable(graphDoc([
    {
      id: "urn:j:root", type: "Journey", defaultEntry: "urn:e:root",
      entries: [{ id: "urn:e:root", type: "JourneyEntry", state: "urn:s:comp" }],
      states: [
        { id: "urn:s:comp", type: "CompositeState", label: "Comp", subjourneys: ["urn:j:child"] },
        state("urn:s:other")
      ],
      transitions: [
        adj("urn:adj:comp-other", "urn:s:comp", "urn:s:other"),
        cmdEdge("urn:t:comp-cmd", "urn:s:comp", "urn:s:other"),
        cmdEdge("urn:t:other-cmd", "urn:s:other", "urn:s:comp")
      ]
    },
    {
      id: "urn:j:child", type: "Journey", defaultEntry: "urn:e:c1",
      entries: [{ id: "urn:e:c1", type: "JourneyEntry", state: "urn:s:c1" }],
      states: [state("urn:s:c1")]
    },
    goCommand,
    adjMat("urn:mat:from-c1", "urn:adj:comp-other", "ujgoperability:forward", "urn:s:c1"),
    adjMat("urn:mat:from-other", "urn:adj:comp-other", "ujgoperability:backward")
  ])), "urn:j:root");
  const model = await buildDoc(doc);
  const ctx = { sequence: 0, actorId: tester.personaId, touchpointId: tester.touchpointId, entry: "urn:e:root", references: {} };

  const scope = [{ journey: "urn:j:root" }];
  const crossing = { kind: "transition", transition: "urn:adj:comp-other", from: { scope, vertex: "urn:s:comp", vertexOccurrence: "o2" }, to: { scope, vertex: "urn:s:other" }, sourceStates: ["urn:s:c1"] } as const;
  const rejectedInstructions: readonly [string, Parameters<typeof lowerStep>[1], (error: unknown) => boolean][] = [
    ["missing adjacency direction", crossing, unsupported(/urn:adj:comp-other has no Command, and is not crossed as an AdjacentTransition/)],
    ["a Command taken at a CompositeState", { ...crossing, transition: "urn:t:comp-cmd" }, unsupported(/Command-backed Transition leaving a CompositeState is not supported/)],
    ["an undeclared transition", { ...crossing, transition: "urn:t:none" }, invalidDoc(/Expected urn:t:none to be a transition/)]
  ];
  for (const [label, instruction, matcher] of rejectedInstructions) {
    assert.throws(() => lowerStep(model, instruction, ctx), matcher, label);
  }

  // The crossing is lowered from its CompositeState, with only what is declared for where it is taken.
  const declaredFrom = (sourceStates: readonly string[]) => {
    const lowered = movementOf(lowerStep(model, { ...crossing, direction: "forward", sourceStates }, ctx));
    assert.deepEqual([lowered.from.id, lowered.from.type, lowered.to.id, lowered.to.type], ["urn:s:comp", "CompositeState", "urn:s:other", "State"]);
    return materializationsOf(completeMovement(model, lowered));
  };
  assert.deepEqual(declaredFrom(["urn:s:c1"]), ["urn:mat:from-c1"]);
  for (const empty of [[], ["urn:s:other"]]) {
    assert.throws(() => declaredFrom(empty), unsupported(/urn:adj:comp-other: cannot complete without materialisations/));
  }
});

test("CompositeState entry and departure follow lifecycle semantics, active nested sourceState filtering, and preserve modality ambiguity", async () => {
  const doc = withActor(observable(graphDoc([
    {
      id: "urn:j:root", type: "Journey", defaultEntry: "urn:e:root",
      entries: [
        { id: "urn:e:root", type: "JourneyEntry", state: "urn:s:intro" },
        { id: "urn:e:comp", type: "JourneyEntry", state: "urn:s:comp" }
      ],
      states: [
        state("urn:s:intro"),
        { id: "urn:s:comp", type: "CompositeState", label: "Work area", subjourneys: ["urn:j:left", "urn:j:right"] },
        { id: "urn:s:ambig", type: "CompositeState", label: "Ambiguous", subjourneys: ["urn:j:ambig"] }
      ],
      transitions: [
        adj("urn:adj:intro-comp", "urn:s:intro", "urn:s:comp"),
        adj("urn:adj:comp-ambig", "urn:s:comp", "urn:s:ambig")
      ]
    },
    {
      id: "urn:j:left", type: "Journey", defaultEntry: "urn:e:l1",
      entries: [{ id: "urn:e:l1", type: "JourneyEntry", state: "urn:s:l1" }],
      states: [state("urn:s:l1"), state("urn:s:l2")],
      exits: [{ id: "urn:x:left-done", type: "JourneyExit" }],
      transitions: [
        cmdEdge("urn:t:l-move", "urn:s:l1", "urn:s:l2", "urn:c:left"),
        cmdEdge("urn:t:l-exit", "urn:s:l2", "urn:x:left-done", "urn:c:left")
      ]
    },
    {
      id: "urn:j:right", type: "Journey",
      entries: [{ id: "urn:e:r1", type: "JourneyEntry", state: "urn:s:r1" }],
      states: [state("urn:s:r1")]
    },
    {
      id: "urn:j:ambig", type: "Journey",
      entries: [
        { id: "urn:e:am1", type: "JourneyEntry", state: "urn:s:am1" },
        { id: "urn:e:am2", type: "JourneyEntry", state: "urn:s:am2" }
      ],
      states: [state("urn:s:am1"), state("urn:s:am2")]
    },
    { id: "urn:c:left", type: "Command" },
    adjMat("urn:mat:enter-comp", "urn:adj:intro-comp", "ujgoperability:forward"),
    // Backward leaving Comp: source-specific to urn:s:l1 and urn:s:r1 (two keyboard materializations when both active).
    adjMat("urn:mat:leave-from-l1", "urn:adj:intro-comp", "ujgoperability:backward", "urn:s:l1"),
    adjMat("urn:mat:leave-from-r1", "urn:adj:intro-comp", "ujgoperability:backward", "urn:s:r1"),
    // Forward leaving Comp into ambig: source-specific ONLY to urn:s:l2 (active only after l-move, inapplicable after exit).
    adjMat("urn:mat:to-ambig-from-l2", "urn:adj:comp-ambig", "ujgoperability:forward", "urn:s:l2")
  ])), "urn:j:root");

  const model = await buildDoc(doc);
  const kernel = createKernel(model);

  // 1. Entering CompositeState activates both children via defaultEntry / sole-entry semantics.
  const atIntro = kernel.open({ entry: "urn:e:root" });
  const enterComp = kernel.candidates(atIntro).find((c) => c.edge === "urn:adj:intro-comp")!;
  assert.equal(enterComp.supported, true);
  const inComp = kernel.apply(atIntro, enterComp);
  assert.deepEqual(leaves(inComp), ["urn:s:l1", "urn:s:r1"]);

  // Lowering departure at (l1, r1) retains BOTH keyboard materializations so modality ambiguity handling stays intact.
  const leavePlan = await compileUjgJourneyPlan(
    doc as unknown as UjgDocument,
    followEdges({ entry: "urn:e:root", session: tester }, ["urn:adj:intro-comp", "urn:adj:intro-comp"])
  );
  const leaveOp = leavePlan.operations.filter((op): op is TransitionPlanOperation => op.kind === "transition")[1]!;
  assert.ok(leaveOp.interaction.kind === "input");
  assert.deepEqual(leaveOp.interaction.materializations.map((m) => m.id).sort(), ["urn:mat:leave-from-l1", "urn:mat:leave-from-r1"]);
  assert.ok((leavePlan.source?.references?.scopeLeft as string[]).some((line) => line.includes("urn:t:l-move") && line.includes("left by urn:adj:intro-comp")));

  // 2. Entering ambig fails because it has 2 entries & no defaultEntry.
  const atL2 = kernel.apply(inComp, kernel.candidates(inComp).find((c) => c.edge === "urn:t:l-move")!);
  const toAmbigAtL2 = kernel.candidates(atL2).find((c) => c.edge === "urn:adj:comp-ambig")!;
  assert.throws(() => kernel.apply(atL2, toAmbigAtL2), unsupported(/urn:j:ambig: no entry is selected/));

  // 3. Exiting left excludes it from the active source States: backward via r1 has ONLY r1's materialization.
  const leftExited = exitJourney(atL2, occurrence(atL2, "urn:j:left")!.id, "urn:x:left-done");
  const leaveAfterExit = kernel.candidates(leftExited).find((c) => c.edge === "urn:adj:intro-comp" && c.direction === "backward")!;
  assert.equal(leaveAfterExit.supported, true);
  const leaveInst = instructionFor(model.graph, kernel.take(leftExited, leaveAfterExit));
  const lowered = lowerStep(model, leaveInst.instruction, {
    sequence: 0, actorId: tester.personaId, touchpointId: tester.touchpointId, entry: leaveInst.entry, references: {}
  });
  assert.deepEqual(materializationsOf(completeMovement(model, movementOf(lowered))), ["urn:mat:leave-from-r1"]);
  const backAtIntro = kernel.apply(leftExited, leaveAfterExit);
  assert.deepEqual(leaves(backAtIntro), ["urn:s:intro"]);
  assert.equal(backAtIntro.composites.size, 0);
});

test("invocation protection: permitted crossing inside invoked Journey preserves return; suspended source and direct/indirect departure are blocked; sibling stays available", async () => {
  const raw = await readFixture(invocationSemanticsUrl);
  raw["@context"].push(edContext("operability"));
  // Wrap urn:j:site inside an outer CompositeState to test INDIRECT departure across a suspended source too.
  raw.nodes.push({
    id: "urn:j:outer", type: "Journey", defaultEntry: "urn:e:outer",
    entries: [{ id: "urn:e:outer", type: "JourneyEntry", state: "urn:s:outer-frame" }],
    states: [
      { id: "urn:s:outer-frame", type: "CompositeState", label: "Outer", subjourneys: ["urn:j:site"] },
      state("urn:s:outer-away")
    ],
    transitions: [adj("urn:adj:outer-leave", "urn:s:outer-frame", "urn:s:outer-away")]
  });
  const node = (id: string) => raw.nodes.find((item) => item.id === id)!;
  (node("urn:j:site").transitions as Json[]).push(adj("urn:adj:direct-leave", "urn:s:page", "urn:s:away"));
  (node("urn:j:body").transitions as Json[]).push(adj("urn:adj:on-suspended", "urn:s:home-local", "urn:s:alt"));
  (node("urn:j:footer").transitions as Json[]).push(adj("urn:adj:sibling", "urn:s:footer", "urn:s:footer-1"));
  (node("urn:j:dialog").states as Json[]).push(state("urn:s:dialog-page-2"));
  (node("urn:j:dialog").transitions as Json[]).push(
    adj("urn:adj:inside-dialog", "urn:s:dialog", "urn:s:dialog-page-2"),
    cmdEdge("urn:t:close-from-2", "urn:s:dialog-page-2", "urn:x:dialog-closed", "urn:c:close")
  );
  raw.nodes.push(
    ...bothDirections("urn:adj:outer-leave"),
    ...bothDirections("urn:adj:direct-leave"),
    ...bothDirections("urn:adj:on-suspended"),
    ...bothDirections("urn:adj:sibling"),
    ...bothDirections("urn:adj:inside-dialog")
  );

  const model = await buildDoc(withActor(observable(raw), "urn:j:outer"));
  const kernel = createKernel(model);
  const open = { entry: "urn:e:outer", select: { "urn:j:body": "urn:e:body-with-local" }, session: tester } as const;
  const started = kernel.open(open);
  const bodyBefore = occurrence(started, "urn:j:body")!;
  assert.ok(kernel.candidates(started).some((c) => c.edge === "urn:adj:on-suspended" && c.supported));

  const invoke = kernel.permittedMoves(started).find((c) => c.edge === "urn:inv:share")!;
  const during = kernel.apply(started, invoke);
  const replayAfterInvoke = (name: string, proposal: string, move: ReturnType<typeof candidateRef>) =>
    replay(model, { name }, [{ name: proposal, steps: [{ open }, { move: candidateRef(invoke), session: tester }, { move, session: tester }] }]);

  // 1. Suspended source offers no adjacent crossings (absent / not-offered).
  assert.equal(kernel.candidates(during).some((c) => c.edge === "urn:adj:on-suspended"), false);
  assert.equal(kernel.denialFor(during, kernel.candidates(started).find((c) => c.edge === "urn:adj:on-suspended")!)?.kind, "not-offered");

  // 2. Direct AND indirect CompositeState departure across suspended source are supported, and denied while retained.
  for (const edge of ["urn:adj:direct-leave", "urn:adj:outer-leave"]) {
    const dep = kernel.candidates(during).find((c) => c.edge === edge)!;
    assert.equal(dep.supported, true, `${edge}: retention denies permission, not support`);
    assert.equal(kernel.denialFor(during, dep)?.kind, "constraint");
    assert.throws(() => kernel.apply(during, dep), /not permitted while invocation urn:inv:share/);
    assert.throws(
      () => replayAfterInvoke("escape-probe", "illegal-dep", candidateRef(dep)),
      unsupported(/Resolver escape-probe proposal illegal-dep: .* is proposed while invocation urn:inv:share/)
    );
  }

  // 3. An unrelated sibling crossing is available, and replays up to the invocation's own completion requirement.
  const sibling = kernel.candidates(during).find((c) => c.edge === "urn:adj:sibling")!;
  assert.equal(sibling.supported, true);
  assert.equal(kernel.permittedMoves(during).some((c) => c.edge === "urn:adj:sibling"), true);
  assert.equal(kernel.denialFor(during, sibling), undefined);
  assert.throws(
    () => replayAfterInvoke("sibling-probe", "available-sibling", candidateRef(sibling)),
    unsupported(/Resolver sibling-probe proposal available-sibling: ends while invocation urn:inv:share/)
  );

  // 4. Permitted AdjacentTransition INSIDE invoked Journey preserves invokedFrom and legitimate own-exit return.
  const inside = kernel.permittedMoves(during).find((c) => c.edge === "urn:adj:inside-dialog")!;
  assert.equal(inside.supported, true);
  const atDialog2 = kernel.apply(during, inside);
  const dialogAfter = occurrence(atDialog2, "urn:j:dialog")!;
  assert.deepEqual(dialogAfter.invokedFrom, { edge: "urn:inv:share", source: bodyBefore.vertexOccurrence });
  assert.equal(dialogAfter.vertex, "urn:s:dialog-page-2");

  const close2 = kernel.permittedMoves(atDialog2).find((c) => c.edge === "urn:t:close-from-2")!;
  const returned = kernel.apply(atDialog2, close2);
  assert.equal(occurrence(returned, "urn:j:dialog"), undefined);
  assert.deepEqual(occurrence(returned, "urn:j:body"), bodyBefore);
  assert.deepEqual(resolveMove(model, close2, atDialog2, returned).invocationReturn, {
    edge: "urn:inv:share", source: bodyBefore.vertexOccurrence, exit: "urn:x:dialog-closed"
  });
  assert.ok(kernel.permittedMoves(returned).some((c) => c.edge === "urn:adj:sibling"));
});

test("StateCollection member adjacency remains unresolved without concrete source identity", async () => {
  const endpoints = { materializationSourceLocator: "urn:loc:item-a", materializationDestinationLocator: "urn:loc:item-b" };
  const doc = singleJourneyDoc(["urn:s:item"], [], [
    { id: "urn:col:items", type: "StateCollection", memberState: "urn:s:item", memberTransitions: ["urn:adj:neighbors"] },
    adj("urn:adj:neighbors", "urn:s:item", "urn:s:item"),
    { id: "urn:loc:item-a", type: "AccessibleLocator", role: "listitem" },
    { id: "urn:loc:item-b", type: "AccessibleLocator", role: "listitem" },
    ...bothDirections("urn:adj:neighbors").map((mat) => ({ ...mat, ...endpoints }))
  ]);
  (doc["@context"] as string[]).push(edContext("observability"));
  const model = await buildDoc(doc);
  const started = activateRoot(model.graph, emptyConfiguration, "urn:e:root").configuration;
  const list = createKernel(model).candidates(started);
  assert.deepEqual(list.map((c) => [c.rule, c.edge, c.supported]), [["state-collection", "urn:adj:neighbors", false], ["state-collection", "urn:adj:neighbors", false]]);
  assert.throws(() => createKernel(model).apply(started, list[0]!), /not supported/);
});

test("Scenario explicit selection: A <-> B -> C reaches C; standalone A <-> B stops at B; omitted selection fails closed on ambiguity or ping-pong", async () => {
  // 1. A <-> B, B -> C walks A -> B -> C when selected explicitly.
  const chainPlan = await compileDoc(singleJourneyDoc(
    ["urn:s:a", "urn:s:b", "urn:s:c"],
    [adj("urn:adj:ab", "urn:s:a", "urn:s:b"), cmdEdge("urn:t:bc", "urn:s:b", "urn:s:c")],
    [goCommand, ...bothDirections("urn:adj:ab")]
  ), withSelect([{ target: "urn:s:b" }, { command: "urn:c:go" }]));
  assert.deepEqual(
    chainPlan.operations.filter((op) => op.kind === "transition").map((op) => op.source!.references!.graphNodeId),
    ["urn:adj:ab", "urn:t:bc"]
  );
  assert.equal(chainPlan.operations.at(-1)?.kind === "state" && chainPlan.operations.at(-1)!.source!.references!.graphNodeId, "urn:s:c");

  // 2. Standalone A <-> B reaches B and terminates as completed without automatic reverse suppression.
  const pairModel = await buildDoc(singleJourneyDoc(["urn:s:a", "urn:s:b"], [adj("urn:adj:ab", "urn:s:a", "urn:s:b")], bothDirections("urn:adj:ab")));
  const { configuration: pairStart } = activateRoot(pairModel.graph, emptyConfiguration, "urn:e:root");
  const walkedPair = walkSubject(pairModel, pairStart, occurrence(pairStart, "urn:j:root")!.vertexOccurrence, { select: [{ direction: "forward" }] });
  assert.deepEqual(walkedPair.moves.map((m) => [m.candidate.edge, m.candidate.direction]), [["urn:adj:ab", "forward"]]);
  assert.equal(walkedPair.endpoint, "completed");
  assert.deepEqual(leaves(walkedPair.configuration), ["urn:s:b"]);

  // 3. Omitting `select` fails closed on multiple alternatives (no incoming-crossing suppression or cycle hashing).
  const rejectedScenarios: readonly [string, readonly string[], Json[], Json[], RegExp][] = [
    [
      "adjacent neighbor + forward Transition at A is ambiguous",
      ["urn:s:a", "urn:s:b", "urn:s:c"],
      [adj("urn:adj:ab", "urn:s:a", "urn:s:b"), cmdEdge("urn:t:ac", "urn:s:a", "urn:s:c")],
      [goCommand, ...bothDirections("urn:adj:ab")],
      /Ambiguous selection in urn:step:main: urn:adj:ab, urn:t:ac/
    ],
    [
      "ring of three adjacencies is ambiguous at the start",
      ["urn:s:a", "urn:s:b", "urn:s:c"],
      [adj("urn:adj:ab", "urn:s:a", "urn:s:b"), adj("urn:adj:bc", "urn:s:b", "urn:s:c"), adj("urn:adj:ca", "urn:s:c", "urn:s:a")],
      [...bothDirections("urn:adj:ab"), ...bothDirections("urn:adj:bc"), ...bothDirections("urn:adj:ca")],
      /Ambiguous selection in urn:step:main: urn:adj:ab, urn:adj:ca/
    ],
    [
      "after crossing A -> B, backward adjacency and other outgoing edges all compete without select",
      ["urn:s:a", "urn:s:b", "urn:s:c", "urn:s:d"],
      [adj("urn:adj:ab", "urn:s:a", "urn:s:b"), cmdEdge("urn:t:bc", "urn:s:b", "urn:s:c"), cmdEdge("urn:t:bd", "urn:s:b", "urn:s:d")],
      [goCommand, ...bothDirections("urn:adj:ab")],
      /Ambiguous selection in urn:step:main: urn:adj:ab, urn:t:bc, urn:t:bd/
    ],
    [
      "unbounded A <-> B without select hits the compatibility step limit",
      ["urn:s:a", "urn:s:b"],
      [adj("urn:adj:ab", "urn:s:a", "urn:s:b")],
      bothDirections("urn:adj:ab"),
      /exceeds 256 steps without completing/
    ]
  ];
  for (const [label, states, transitions, extraNodes, pattern] of rejectedScenarios) {
    await assert.rejects(compileDoc(singleJourneyDoc(states, transitions, extraNodes)), unsupported(pattern), label);
  }
});

test("pending required exit-continuation defers a supported AdjacentTransition with a required denial", async () => {
  const pendingDoc = await readFixture(movesSemanticsUrl);
  pendingDoc["@context"].push(edContext("observability"), edContext("operability"));
  (pendingDoc.nodes.find((node) => node.id === "urn:j:header")!.transitions as Json[]).push(adj("urn:adj:header", "urn:s:home", "urn:s:menu"));
  pendingDoc.nodes.push(...bothDirections("urn:adj:header"));

  const pendingKernel = createKernel(await buildDoc(pendingDoc));
  const pendingStart = pendingKernel.open({ entry: "urn:e:site" });
  const bodyExited = exitJourney(pendingStart, occurrence(pendingStart, "urn:j:body")!.id, "urn:x:body-done");
  const deferredAdj = pendingKernel.candidates(bodyExited).find((c) => c.edge === "urn:adj:header")!;
  assert.equal(deferredAdj.supported, true);
  assert.equal(pendingKernel.denialFor(bodyExited, deferredAdj)?.kind, "required");
  assert.throws(
    () => pendingKernel.apply(bodyExited, deferredAdj),
    /not permitted while the required exit continuation urn:t:leave-on-done is pending/
  );
});

test("explicit selection interleaves sibling moves and crosses a fresh sibling-replaced adjacency backward", async () => {
  // 1. Co-present sibling moves run only in the explicitly selected order; no automatic reversal or scheduling.
  const siblingDoc = graphDoc([
    ...frameNodes(["urn:j:left", "urn:j:right"]),
    {
      id: "urn:j:left", type: "Journey", defaultEntry: "urn:e:la",
      entries: [{ id: "urn:e:la", type: "JourneyEntry", state: "urn:s:la" }],
      states: [state("urn:s:la"), state("urn:s:lb")],
      transitions: [adj("urn:adj:left", "urn:s:la", "urn:s:lb")]
    },
    {
      id: "urn:j:right", type: "Journey", defaultEntry: "urn:e:r1",
      entries: [{ id: "urn:e:r1", type: "JourneyEntry", state: "urn:s:r1" }],
      states: [state("urn:s:r1"), state("urn:s:r2"), state("urn:s:r3")],
      transitions: [cmdEdge("urn:t:r12", "urn:s:r1", "urn:s:r2"), cmdEdge("urn:t:r23", "urn:s:r2", "urn:s:r3")]
    },
    goCommand,
    ...bothDirections("urn:adj:left")
  ]);
  const sibPlan = await compileDoc(siblingDoc, withSelect([{ target: "urn:s:lb" }, { command: "urn:c:go" }, { command: "urn:c:go" }]));
  assert.deepEqual(
    sibPlan.operations.filter((op) => op.kind === "transition").map((op) => op.source!.references!.graphNodeId),
    ["urn:adj:left", "urn:t:r12", "urn:t:r23"]
  );

  // 2. Fresh occurrence of B via sibling CompositionTransition (B -> C -> B) exposes adj backward to A.
  const freshModel = await buildDoc(graphDoc([
    ...frameNodes(["urn:j:ctrl", "urn:j:pages"]),
    {
      id: "urn:j:ctrl", type: "Journey", defaultEntry: "urn:e:ctrl",
      entries: [{ id: "urn:e:ctrl", type: "JourneyEntry", state: "urn:s:ctrl" }],
      states: [{
        id: "urn:s:ctrl", type: "State",
        toEntryTransitions: [{ id: "urn:ct:to-c", type: "CompositionTransition", toEntry: "urn:e:pc", command: "urn:c:go" }]
      }]
    },
    {
      id: "urn:j:pages", type: "Journey", defaultEntry: "urn:e:pa",
      entries: [
        { id: "urn:e:pa", type: "JourneyEntry", state: "urn:s:pa" },
        { id: "urn:e:pc", type: "JourneyEntry", state: "urn:s:pc" }
      ],
      states: [state("urn:s:pa"), state("urn:s:pb"), state("urn:s:pc")],
      transitions: [adj("urn:adj:ab", "urn:s:pa", "urn:s:pb"), cmdEdge("urn:t:cb", "urn:s:pc", "urn:s:pb")]
    },
    goCommand,
    ...bothDirections("urn:adj:ab")
  ]));
  const start = activateRoot(freshModel.graph, emptyConfiguration, "urn:e:root").configuration;
  const walked = walkSubject(freshModel, start, occurrence(start, "urn:j:root")!.vertexOccurrence, {
    select: [{ target: "urn:s:pb" }, { journey: "urn:j:ctrl" }, { target: "urn:s:pb" }, { direction: "backward" }]
  });
  assert.deepEqual(walked.moves.at(-1)?.candidate && [walked.moves.at(-1)!.candidate.edge, walked.moves.at(-1)!.candidate.direction], ["urn:adj:ab", "backward"]);
});

test("Scenario guard eligibility composes unchanged after an AdjacentTransition", async () => {
  const plan = await compileDoc(singleJourneyDoc(
    ["urn:s:a", "urn:s:b", "urn:s:ok", "urn:s:err"],
    [
      adj("urn:adj:ab", "urn:s:a", "urn:s:b"),
      cmdEdge("urn:t:ok", "urn:s:b", "urn:s:ok", "urn:c:go", { condition: "urn:cond:ok" }),
      cmdEdge("urn:t:err", "urn:s:b", "urn:s:err", "urn:c:go", { condition: "urn:cond:err" })
    ],
    [
      goCommand,
      { id: "urn:cond:ok", type: "Condition" },
      { id: "urn:cond:err", type: "Condition" },
      { id: "urn:set:submit", type: "ConditionalTransitionSet", conditionTransitions: ["urn:t:ok", "urn:t:err"] },
      ...bothDirections("urn:adj:ab")
    ],
    { extraContexts: ["condition"], stepConditions: ["urn:cond:ok"] }
  ), withSelect([{ target: "urn:s:b" }, { command: "urn:c:go" }]));
  assert.deepEqual(
    plan.operations.filter((op) => op.kind === "transition").map((op) => op.source!.references!.graphNodeId),
    ["urn:adj:ab", "urn:t:ok"]
  );
  assert.ok((plan.source?.references?.conditionExcluded as string[]).some((line) => line.includes("urn:t:err")));
});
