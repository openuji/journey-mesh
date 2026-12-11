// Stage 8b AdjacentTransition: direction-specific discovery, support and lowering; State and CompositeState
// entry/departure with active nested sourceState filtering; fail-closed lowering; invocation protection; Scenario-local
// non-backtracking and cycle detection; and deliberate custom-resolver reversal.
import assert from "node:assert/strict";
import test from "node:test";

import type { TransitionPlanOperation } from "@journey-mesh/execution-model";

import { compileUjgJourneyPlan, loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "../src/index.js";
import { lowerStep } from "../src/lowering/lower.js";
import { buildUjgModel } from "../src/model/build.js";
import { matchingMaterializations, type UjgModel } from "../src/model/model.js";
import { replay } from "../src/planner/replay.js";
import { candidateRef } from "../src/planner/resolver.js";
import { occurrenceOnce } from "../src/planner/resolvers/scenario/progression.js";
import { walk as walkWith, type WalkPolicies } from "../src/planner/resolvers/scenario/resolve.js";
import { roundRobin } from "../src/planner/resolvers/scenario/scheduling.js";
import { emptyConfiguration, withJourney, type Configuration } from "../src/semantics/configuration.js";
import { apply, candidates, createKernel, observableLeaves, permittedMoves } from "../src/semantics/kernel.js";
import { selectionOf, unauthorized, type Movement } from "../src/semantics/movement.js";
import { activateRoot, exitJourney } from "../src/semantics/scope.js";
import { resolveMove } from "../src/semantics/walk.js";
import { edContext } from "./ed-fixtures.js";
import { observable, readFixture, tester, withActor, type JsonDocument } from "./support/observable.js";
import { followEdges } from "./support/resolvers.js";

type Json = Record<string, unknown>;
type OpDirection = "ujgoperability:forward" | "ujgoperability:backward";

const defaults: WalkPolicies = { progression: occurrenceOnce, scheduling: roundRobin };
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
  "@context": ["core", "graph", "operability", "scenario", ...extraContexts].map(edContext),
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

test("executable adjacent-pages fixture compiles forward cleanly under Scenario and round-trips A -> B -> A under a custom resolver", async () => {
  const plan = await compileUjgJourneyPlan(adjacentPagesUrl);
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
  assert.ok((plan.source?.references?.notSelected as string[]).some((entry) => entry.includes("immediate reverse of incoming crossing")));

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

test("a direction lacking an applicable materialization remains unsupported and never reuses the opposite direction", async () => {
  const doc = singleJourneyDoc(
    ["urn:s:a", "urn:s:b"],
    [adj("urn:adj:ab", "urn:s:a", "urn:s:b")],
    [adjMat("urn:mat:fwd", "urn:adj:ab", "ujgoperability:forward")],
    { entryState: "urn:s:b", extraEntries: [{ id: "urn:e:a", type: "JourneyEntry", state: "urn:s:a" }] }
  );
  const kernel = createKernel(await buildDoc(doc));
  const atB = kernel.open({ entry: "urn:e:root" });
  const [backward] = kernel.candidates(atB);
  assert.throws(() => kernel.instruction(atB, { ...backward, direction: "sideways" as never }), /requires direction/);
  assert.equal(backward?.rule, "adjacent");
  assert.equal(backward?.direction, "backward");
  assert.equal(backward?.target, "urn:s:a");
  assert.equal(backward?.supported, false);
  assert.match(backward?.reason ?? "", /operability:backward.*no applicable TransitionMaterialization/);
  assert.throws(() => kernel.apply(atB, backward!), /not supported/);

  // Starting at B under Scenario fails blocked because backward has no materialization.
  await assert.rejects(compileDoc(doc), unsupported(/Blocked at urn:j:flow \(o\d+\): urn:adj:ab:.*operability:backward/));

  // Starting at A with only forward materialization: Scenario crosses A -> B and omits the unsupported immediate reverse.
  const fromA = structuredClone(doc);
  fromA.nodes.find((node) => node.id === "urn:j:flow")!.defaultEntry = "urn:e:a";
  const plan = await compileDoc(fromA);
  assert.deepEqual(plan.operations.map((op) => op.source!.references!.graphNodeId), ["urn:s:a", "urn:adj:ab", "urn:s:b"]);

  // Custom resolver attempting the unmaterialized backward crossing after A -> B is rejected by replay.
  const modelFromA = await buildDoc(withActor(observable(fromA), "urn:j:root"));
  const kernelFromA = createKernel(modelFromA);
  const openedA = kernelFromA.open({ entry: "urn:e:root" });
  const fwd = kernelFromA.candidates(openedA)[0]!;
  const bwd = kernelFromA.candidates(kernelFromA.apply(openedA, fwd))[0]!;
  assert.equal(bwd.supported, false);
  assert.throws(
    () => replay(modelFromA, { name: "reverse-probe" }, [{
      name: "try-bwd",
      steps: [
        { open: { entry: "urn:e:root", session: tester } },
        { move: candidateRef(fwd), session: tester },
        { move: candidateRef(bwd), session: tester }
      ]
    }]),
    unsupported(/Resolver reverse-probe proposal try-bwd: urn:adj:ab at o\d+ is not a current supported candidate/)
  );
});

test("fail-closed materialization matching and malformed/incomplete lowering instructions are rejected", async () => {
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

  // Missing sourceStates fails closed and never authorizes source-specific materializations.
  assert.deepEqual(matchingMaterializations(model, "urn:adj:comp-other", { direction: "operability:forward" }), []);
  assert.deepEqual(matchingMaterializations(model, "urn:adj:comp-other", { direction: "operability:forward", sourceStates: [] }), []);
  assert.deepEqual(
    matchingMaterializations(model, "urn:adj:comp-other", { direction: "operability:forward", sourceStates: ["urn:s:c1"] }).map((m) => m.id),
    ["urn:mat:from-c1"]
  );

  const rejectedInstructions: readonly [string, Parameters<typeof lowerStep>[1], (error: unknown) => boolean][] = [
    ["missing adjacency direction", { kind: "transition", transition: "urn:adj:comp-other" }, invalidDoc(/requires direction operability:forward or operability:backward/)],
    ["invalid adjacency direction", { kind: "transition", transition: "urn:adj:comp-other", direction: "sideways" as never }, invalidDoc(/requires direction operability:forward or operability:backward/)],
    ["unprefixed candidate direction", { kind: "transition", transition: "urn:adj:comp-other", direction: "forward" as never }, invalidDoc(/requires direction operability:forward or operability:backward/)],
    ["CompositeState departure missing sourceStates", { kind: "transition", transition: "urn:adj:comp-other", direction: "operability:forward" }, invalidDoc(/leaving CompositeState urn:s:comp requires active sourceStates/)],
    ["CompositeState departure empty sourceStates", { kind: "transition", transition: "urn:adj:comp-other", direction: "operability:forward", sourceStates: [] }, unsupported(/no applicable TransitionMaterialization/)],
    ["control flow without a child exit", { kind: "control-flow", transition: "urn:t:other-cmd" }, invalidDoc(/control-flow requires a declared child exit/)],
    ["ordinary Transition from CompositeState", { kind: "transition", transition: "urn:t:comp-cmd" }, invalidDoc(/Expected urn:s:comp to be State/)],
    ["ordinary Transition with direction", { kind: "transition", transition: "urn:t:other-cmd", direction: "operability:forward" }, invalidDoc(/Transition instruction cannot specify adjacency direction or sourceStates/)],
    ["ordinary Transition with sourceStates", { kind: "transition", transition: "urn:t:other-cmd", sourceStates: ["urn:s:other"] }, invalidDoc(/Transition instruction cannot specify adjacency direction or sourceStates/)]
  ];
  for (const [label, instruction, matcher] of rejectedInstructions) {
    assert.throws(() => lowerStep(model, instruction, ctx), matcher, label);
  }

  // Valid sourceStates lowers cleanly with CompositeState from ref.
  const loweredComp = lowerStep(model, {
    kind: "transition", transition: "urn:adj:comp-other", direction: "operability:forward", sourceStates: ["urn:s:c1"]
  }, ctx);
  assert.ok(loweredComp.kind === "transition");
  assert.deepEqual([loweredComp.from.id, loweredComp.from.type, loweredComp.to.id, loweredComp.to.type], [
    "urn:s:comp", "CompositeState", "urn:s:other", "State"
  ]);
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

  // At (l1, r1): backward leaving Comp is supported (both l1 and r1 match); to-ambig (requires l2) is unsupported.
  assert.equal(kernel.candidates(inComp).find((c) => c.edge === "urn:adj:intro-comp" && c.direction === "backward")?.supported, true);
  assert.equal(kernel.candidates(inComp).find((c) => c.edge === "urn:adj:comp-ambig")?.supported, false);

  // Lowering departure at (l1, r1) retains BOTH keyboard materializations so modality ambiguity handling stays intact.
  const leavePlan = await compileUjgJourneyPlan(
    doc as unknown as UjgDocument,
    followEdges({ entry: "urn:e:root", session: tester }, ["urn:adj:intro-comp", "urn:adj:intro-comp"])
  );
  const leaveOp = leavePlan.operations.filter((op): op is TransitionPlanOperation => op.kind === "transition")[1]!;
  assert.ok(leaveOp.interaction.kind === "input");
  assert.deepEqual(leaveOp.interaction.materializations.map((m) => m.id).sort(), ["urn:mat:leave-from-l1", "urn:mat:leave-from-r1"]);
  assert.ok((leavePlan.source?.references?.scopeLeft as string[]).some((line) => line.includes("urn:t:l-move") && line.includes("left by urn:adj:intro-comp")));

  // 2. Moving left to l2 enables to-ambig (entering ambig fails unsupported because ambig has 2 entries & no defaultEntry).
  const atL2 = kernel.apply(inComp, kernel.candidates(inComp).find((c) => c.edge === "urn:t:l-move")!);
  const toAmbigAtL2 = kernel.candidates(atL2).find((c) => c.edge === "urn:adj:comp-ambig")!;
  assert.equal(toAmbigAtL2.supported, true);
  assert.throws(() => kernel.apply(atL2, toAmbigAtL2), unsupported(/urn:j:ambig: no entry is selected/));

  // 3. Exiting left excludes it from activeSourceStates: to-ambig becomes unsupported, while backward via r1 lowers ONLY r1's materialization.
  const leftExited = exitJourney(atL2, occurrence(atL2, "urn:j:left")!.id, "urn:x:left-done");
  assert.equal(kernel.candidates(leftExited).find((c) => c.edge === "urn:adj:comp-ambig")?.supported, false);
  const leaveAfterExit = kernel.candidates(leftExited).find((c) => c.edge === "urn:adj:intro-comp" && c.direction === "backward")!;
  assert.equal(leaveAfterExit.supported, true);
  const leaveInst = kernel.instruction(leftExited, leaveAfterExit);
  const lowered = lowerStep(model, leaveInst.instruction, {
    sequence: 0, actorId: tester.personaId, touchpointId: tester.touchpointId, entry: leaveInst.entry, references: {}
  });
  assert.ok(lowered.kind === "transition" && lowered.interaction.kind === "input");
  assert.deepEqual(lowered.interaction.materializations.map((m) => m.id), ["urn:mat:leave-from-r1"]);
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

test("Journey self-re-entry and directed or adjacent member moves with the same endpoints retain their distinct ownership", async () => {
  const item = "urn:s:item", other = "urn:s:other";
  const self = cmdEdge("urn:t:self", item, item), next = cmdEdge("urn:t:member", item, item);
  const neighbor = "urn:adj:neighbors";
  const doc = singleJourneyDoc([item, other], [self, cmdEdge("urn:t:leave", item, other)], [
    goCommand, { id: "urn:col:items", type: "StateCollection", memberState: item, memberTransitions: [next.id, neighbor] },
    next, adj(neighbor, item, item), ...bothDirections(neighbor)
  ]);
  const model = await buildDoc(doc), kernel = createKernel(model);
  const start = kernel.open({ entry: "urn:e:root" });
  const offered = kernel.candidates(start);
  const members = offered.filter(c => c.rule === "state-collection");
  assert.deepEqual(members.map(c => [c.edge, c.direction, c.command, c.target, c.supported]), [
    [neighbor, "backward", undefined, item, false], [neighbor, "forward", undefined, item, false],
    [next.id, undefined, goCommand.id, item, false]
  ]);
  const reenter = offered.find(c => c.edge === self.id)!;
  const source = start.journeys.get(reenter.source)!;
  const enter: Movement = { kind: "enter", occurrence: source.id, vertex: item };
  const denial = (candidate: typeof reenter, movement = enter) => unauthorized({ model, before: start, candidate }, movement);
  for (const candidate of members) {
    assert.equal(denial(candidate), undefined, "abstract Graph relationship");
    assert.ok(denial({ ...candidate, rule: "transition" }), "a member declaration cannot authorize a Journey-owned move");
    assert.throws(() => kernel.apply(start, candidate), /not supported/);
    assert.throws(() => kernel.instruction(start, candidate), /no execution instruction/);
  }
  assert.ok(denial({ ...reenter, rule: "state-collection" }));
  assert.ok(denial({ ...members[0], direction: "sideways" as never }));
  assert.ok(denial({ ...members[2], direction: "forward" }));
  assert.ok(denial({ ...members[0], target: other }, { ...enter, vertex: other }));
  assert.ok(denial({ ...reenter, edge: "urn:t:undeclared" }));
  assert.equal(denial(reenter), undefined);
  const renewed = kernel.apply(start, reenter).journeys.get(source.id)!;
  assert.equal(renewed.vertex, item);
  assert.notEqual(renewed.vertexOccurrence, source.vertexOccurrence);
  const leave = offered.find(c => c.target === other)!;
  assert.equal(kernel.apply(start, leave).journeys.get(source.id)!.vertex, other);
  const collection = doc.nodes.find(n => n.id === "urn:col:items")!;
  collection.memberTransitions = [self.id];
  await assert.rejects(buildDoc(doc), invalidDoc(/member transitions must connect members and cannot appear in transitions/));
});

test("a composite member continuation schedules the parent subtree and blocks replay once its own child exits", async () => {
  const doc = await readFixture(movesSemanticsUrl);
  const site = doc.nodes.find(n => n.id === "urn:j:site")!;
  const transitions = site.transitions as Json[];
  const again = transitions.find(t => t.id === "urn:t:again")!;
  site.transitions = transitions.filter(t => t !== again);
  doc.nodes.push(again, { id: "urn:col:pages", type: "StateCollection", memberState: again.from, memberTransitions: [again.id] });
  const model = await buildDoc(withActor(doc, "urn:j:site")), kernel = createKernel(model);
  const open = { entry: "urn:e:site", select: { "urn:j:body": "urn:e:body-help" }, session: tester };
  const before = kernel.open(open), initial = kernel.candidates(before);
  const parent = occurrence(before, "urn:j:site")!, header = occurrence(before, "urn:j:header")!;
  const retry = initial.find(c => c.edge === "urn:t:retry")!;
  assert.ok(!initial.some(c => c.edge === again.id));
  assert.deepEqual(kernel.footprint(before, retry).writes, new Set([retry.source, parent.id, header.id]));

  const after = kernel.apply(before, retry);
  const [required] = kernel.permittedMoves(after);
  assert.deepEqual(kernel.permittedMoves(after).map(c => [c.edge, c.rule, c.required, c.supported, c.child, c.toEntry]), [
    [again.id, "state-collection", true, false, retry.source, "urn:e:body-second"]
  ]);
  assert.equal(kernel.completionBlocker(after)?.kind, "required");
  assert.equal(kernel.denialFor(after, initial.find(c => c.edge === "urn:t:open-menu")!)?.kind, "required");
  assert.throws(() => kernel.apply(after, required), /StateCollection urn:col:pages/);
  const intent: Movement = { kind: "enter", occurrence: parent.id, vertex: parent.vertex, selection: selectionOf(model, required.toEntry) };
  const refusal = (config: Configuration, claim = required, movement = intent) =>
    unauthorized({ model, before: config, candidate: claim }, movement);
  assert.equal(refusal(after), undefined);
  assert.ok(refusal(before), "a scheduled exit has not happened");
  assert.ok(refusal(after, { ...required, child: header.id }));
  const exited = after.journeys.get(retry.source)!;
  assert.ok(refusal(withJourney(after, { ...exited, parentScope: header.vertexOccurrence })), "right exit in the wrong parent stay");
  assert.ok(refusal(after, { ...required, child: undefined }));
  assert.ok(refusal(after, { ...required, required: false }));
  assert.ok(refusal(after, { ...required, rule: "exit-continuation" }));
  assert.ok(refusal(after, required, { ...intent, selection: selectionOf(model, "urn:e:body-main") }));
  assert.ok(!kernel.candidates(exitJourney(before, retry.source, "urn:x:body-done")).some(c => c.edge === again.id));

  const steps = [{ open }, { session: tester, move: candidateRef(retry) }];
  const run = (proposed: typeof steps) => replay(model, { name: "probe" }, [{ name: "continuation", steps: proposed }], kernel);
  assert.throws(() => run(steps), /ends before the required exit continuation urn:t:again/);
  assert.throws(() => run([...steps, { session: tester, move: candidateRef(required) }]), /not a current supported candidate/);
});

test("Scenario progression: A <-> B -> C reaches C; standalone A <-> B terminates; unresolved alternatives, cycles and fresh self-loops fail accurately", async () => {
  // 1. A <-> B, B -> C walks A -> B -> C without reversing.
  const chainPlan = await compileDoc(singleJourneyDoc(
    ["urn:s:a", "urn:s:b", "urn:s:c"],
    [adj("urn:adj:ab", "urn:s:a", "urn:s:b"), cmdEdge("urn:t:bc", "urn:s:b", "urn:s:c")],
    [goCommand, ...bothDirections("urn:adj:ab")]
  ));
  assert.deepEqual(
    chainPlan.operations.filter((op) => op.kind === "transition").map((op) => op.source!.references!.graphNodeId),
    ["urn:adj:ab", "urn:t:bc"]
  );
  assert.equal(chainPlan.operations.at(-1)?.kind === "state" && chainPlan.operations.at(-1)!.source!.references!.graphNodeId, "urn:s:c");

  // 2. Standalone A <-> B reaches B and terminates as quiescent.
  const pairModel = await buildDoc(singleJourneyDoc(["urn:s:a", "urn:s:b"], [adj("urn:adj:ab", "urn:s:a", "urn:s:b")], bothDirections("urn:adj:ab")));
  const { configuration: pairStart } = activateRoot(pairModel, emptyConfiguration, "urn:e:root");
  const walkedPair = walkWith(pairModel, pairStart, occurrence(pairStart, "urn:j:root")!.vertexOccurrence, defaults);
  assert.deepEqual(walkedPair.moves.map((m) => [m.candidate.edge, m.candidate.direction]), [["urn:adj:ab", "forward"]]);
  assert.equal(walkedPair.endpoint, "quiescent");
  assert.deepEqual(leaves(walkedPair.configuration), ["urn:s:b"]);

  // 3. Closely related unresolved-branch, genuine-cycle, separate-back-edge, and fresh self-loop cases.
  const rejectedScenarios: readonly [string, readonly string[], Json[], Json[], RegExp][] = [
    [
      "adjacent neighbor + forward Transition at A is ambiguous",
      ["urn:s:a", "urn:s:b", "urn:s:c"],
      [adj("urn:adj:ab", "urn:s:a", "urn:s:b"), cmdEdge("urn:t:ac", "urn:s:a", "urn:s:c")],
      [goCommand, ...bothDirections("urn:adj:ab")],
      /Unresolved branch at urn:j:flow \(o\d+\): urn:adj:ab, urn:t:ac/
    ],
    [
      "ring of three adjacencies is ambiguous at the start",
      ["urn:s:a", "urn:s:b", "urn:s:c"],
      [adj("urn:adj:ab", "urn:s:a", "urn:s:b"), adj("urn:adj:bc", "urn:s:b", "urn:s:c"), adj("urn:adj:ca", "urn:s:c", "urn:s:a")],
      [...bothDirections("urn:adj:ab"), ...bothDirections("urn:adj:bc"), ...bothDirections("urn:adj:ca")],
      /Unresolved branch at urn:j:flow \(o\d+\): urn:adj:ab, urn:adj:ca/
    ],
    [
      "multiple remaining alternatives at B after crossing stay unresolved",
      ["urn:s:a", "urn:s:b", "urn:s:c", "urn:s:d"],
      [adj("urn:adj:ab", "urn:s:a", "urn:s:b"), cmdEdge("urn:t:bc", "urn:s:b", "urn:s:c"), cmdEdge("urn:t:bd", "urn:s:b", "urn:s:d")],
      [goCommand, ...bothDirections("urn:adj:ab")],
      /Unresolved branch at urn:j:flow \(o\d+\): urn:t:bc, urn:t:bd/
    ],
    [
      "genuine cycle A <-> B -> C -> A is detected",
      ["urn:s:a", "urn:s:b", "urn:s:c"],
      [adj("urn:adj:ab", "urn:s:a", "urn:s:b"), cmdEdge("urn:t:bc", "urn:s:b", "urn:s:c"), cmdEdge("urn:t:ca", "urn:s:c", "urn:s:a")],
      [goCommand, ...bothDirections("urn:adj:ab")],
      /Cycle: urn:adj:ab at urn:j:flow \(o\d+\) returns to a resolution state this Step already had/
    ],
    [
      "separate Command Transition B -> A is not suppressed and revisits A into a cycle",
      ["urn:s:a", "urn:s:b"],
      [adj("urn:adj:ab", "urn:s:a", "urn:s:b"), cmdEdge("urn:t:ba", "urn:s:b", "urn:s:a")],
      [goCommand, ...bothDirections("urn:adj:ab")],
      /Cycle: urn:adj:ab at urn:j:flow \(o\d+\) returns to a resolution state this Step already had/
    ],
    [
      "fresh B via self-loop B -> B has no incoming crossing (no false cycle) and exposes unresolved branch",
      ["urn:s:a", "urn:s:b"],
      [adj("urn:adj:ab", "urn:s:a", "urn:s:b"), cmdEdge("urn:t:b-self", "urn:s:b", "urn:s:b")],
      [goCommand, ...bothDirections("urn:adj:ab")],
      /Unresolved branch at urn:j:flow \(o\d+\): urn:adj:ab, urn:t:b-self/
    ]
  ];
  for (const [label, states, transitions, extraNodes, pattern] of rejectedScenarios) {
    await assert.rejects(compileDoc(singleJourneyDoc(states, transitions, extraNodes)), unsupported(pattern), label);
  }
});

test("pending required exit-continuation defers a supported AdjacentTransition with a required denial", async () => {
  const pendingDoc = await readFixture(movesSemanticsUrl);
  pendingDoc["@context"].push(edContext("operability"));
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

test("sibling progression preserves incoming-crossing history and fresh sibling-replaced occurrences permit crossing again", async () => {
  // 1. Co-present sibling moves between J1's crossing and next turn do not erase J1's incoming crossing.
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
  const sibPlan = await compileDoc(siblingDoc);
  assert.deepEqual(
    sibPlan.operations.filter((op) => op.kind === "transition").map((op) => op.source!.references!.graphNodeId),
    ["urn:adj:left", "urn:t:r12", "urn:t:r23"]
  );

  // 2. Fresh occurrence of B via sibling CompositionTransition (B -> C -> B) permits crossing adj backward to A.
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
  let current = activateRoot(freshModel, emptyConfiguration, "urn:e:root").configuration;
  const history = [];
  for (const edge of ["urn:adj:ab", "urn:ct:to-c", "urn:t:cb"]) {
    const candidate = candidates(freshModel, current).find((c) => c.edge === edge)!;
    history.push({ candidate, before: current, required: false });
    current = apply(freshModel, current, candidate);
  }
  const progress = occurrenceOnce(current, permittedMoves(freshModel, current), history);
  assert.deepEqual(progress.selected.map((c) => [c.edge, c.direction]), [["urn:adj:ab", "backward"]]);
});

test("Stage 7 Scenario guard eligibility composes unchanged after an AdjacentTransition", async () => {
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
  ));
  assert.deepEqual(
    plan.operations.filter((op) => op.kind === "transition").map((op) => op.source!.references!.graphNodeId),
    ["urn:adj:ab", "urn:t:ok"]
  );
  assert.ok((plan.source?.references?.conditionExcluded as string[]).some((line) => line.includes("urn:t:err")));
});
