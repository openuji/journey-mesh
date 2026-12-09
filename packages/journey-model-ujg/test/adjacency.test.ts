// Stage 8b AdjacentTransition: direction-specific discovery, support and lowering; State and CompositeState
// entry/departure with active nested sourceState filtering; fail-closed lowering; invocation protection; Scenario-local
// non-backtracking and cycle detection; and deliberate custom-resolver reversal.
import assert from "node:assert/strict";
import test from "node:test";

import type { TransitionPlanOperation } from "@openuji/journey-execution-model";

import { compileUjgJourneyPlan, loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "../src/index.js";
import { lowerStep } from "../src/lowering/lower.js";
import { buildUjgModel } from "../src/model/build.js";
import { matchingMaterializations, type UjgModel } from "../src/model/model.js";
import { replay } from "../src/planner/replay.js";
import { candidateRef } from "../src/planner/resolver.js";
import { occurrenceOnce } from "../src/planner/resolvers/scenario/progression.js";
import { walk as walkWith, type WalkPolicies } from "../src/planner/resolvers/scenario/resolve.js";
import { roundRobin } from "../src/planner/resolvers/scenario/scheduling.js";
import { emptyConfiguration, type Configuration } from "../src/semantics/configuration.js";
import { apply, candidates, createKernel, observableLeaves, permittedMoves } from "../src/semantics/kernel.js";
import { activateRoot, exitJourney } from "../src/semantics/scope.js";
import { resolveMove } from "../src/semantics/walk.js";
import { edContext } from "./ed-fixtures.js";
import { observable, readFixture, tester, withActor, type JsonDocument } from "./support/observable.js";
import { followEdges } from "./support/resolvers.js";

type Json = Record<string, unknown>;

const defaults: WalkPolicies = { progression: occurrenceOnce, scheduling: roundRobin };
const adjacentPagesUrl = new URL("./fixtures/ed/executable/adjacent-pages.yamlld", import.meta.url);
const invocationSemanticsUrl = new URL("./fixtures/ed/semantics/invocation.yamlld", import.meta.url);

const isCompileError = (code: UjgCompileError["code"], message: RegExp) => (error: unknown) =>
  error instanceof UjgCompileError && error.code === code && message.test(error.message);
const unsupported = (message: RegExp) => isCompileError("unsupported-feature", message);
const invalidDoc = (message: RegExp) => isCompileError("invalid-document", message);

const occurrence = (configuration: Configuration, journey: string) =>
  [...configuration.journeys.values()].find((item) => item.journey === journey);
const leaves = (configuration: Configuration) =>
  observableLeaves(configuration).map((item) => item.vertex).sort();

const adjacentMaterialization = (
  id: string,
  transition: string,
  direction: "ujgoperability:forward" | "ujgoperability:backward",
  options: Readonly<{ sourceState?: string; modality?: string; moveKind?: string }> = {}
): Json => ({
  id,
  type: "TransitionMaterialization",
  materializationTransition: transition,
  materializationDirection: direction,
  materializationModality: options.modality ?? "ujgobservability:keyboard",
  ...(options.sourceState ? { materializationSourceState: options.sourceState } : {}),
  materializationSteps: [{
    id: `${id}:step`,
    type: "MoveStep",
    stepMoveKind: options.moveKind ?? (direction === "ujgoperability:forward" ? "ujgoperability:nextStop" : "ujgoperability:previousStop")
  }]
});

const bothDirections = (edge: string, prefix = edge): Json[] => [
  adjacentMaterialization(`${prefix}:fwd`, edge, "ujgoperability:forward"),
  adjacentMaterialization(`${prefix}:bwd`, edge, "ujgoperability:backward")
];

const graphDoc = (nodes: Json[], extraContexts: readonly string[] = []): JsonDocument => ({
  "@context": ["core", "graph", "operability", "scenario", ...extraContexts].map(edContext),
  id: "urn:doc:adj",
  type: "UJGDocument",
  nodes
});

async function buildDoc(document: JsonDocument): Promise<UjgModel> {
  return buildUjgModel(await loadUjgDocumentGraph(document as unknown as UjgDocument));
}

async function compileDoc(document: JsonDocument, options?: Parameters<typeof compileUjgJourneyPlan>[1]) {
  return compileUjgJourneyPlan(withActor(observable(document), "urn:j:root") as unknown as UjgDocument, options);
}

/** Single-Journey fixture wrapped in a root CompositeState so Scenario compilation can enter it cleanly. */
function singleJourneyDoc(
  states: Json[],
  transitions: Json[],
  extraNodes: Json[] = [],
  options: Readonly<{ entryState?: string; extraEntries?: Json[]; extraContexts?: readonly string[]; stepConditions?: readonly string[] }> = {}
): JsonDocument {
  const first = options.entryState ?? (states[0]!.id as string);
  return graphDoc([
    {
      id: "urn:j:root", type: "Journey", defaultEntry: "urn:e:root",
      entries: [{ id: "urn:e:root", type: "JourneyEntry", state: "urn:s:frame" }],
      states: [{ id: "urn:s:frame", type: "CompositeState", label: "Frame", subjourneys: ["urn:j:flow"] }]
    },
    {
      id: "urn:j:flow", type: "Journey", defaultEntry: "urn:e:start",
      entries: [{ id: "urn:e:start", type: "JourneyEntry", state: first }, ...(options.extraEntries ?? [])],
      states, transitions
    },
    { id: "urn:scenario:main", type: "Scenario" },
    {
      id: "urn:step:main", type: "Step", scenario: "urn:scenario:main", subject: "urn:s:frame",
      ...(options.stepConditions ? { conditions: [...options.stepConditions] } : {})
    },
    ...extraNodes
  ], options.extraContexts);
}

test("executable adjacent-pages fixture compiles forward cleanly under Scenario and round-trips A -> B -> A under a custom resolver", async () => {
  const plan = await compileUjgJourneyPlan(adjacentPagesUrl);
  assert.deepEqual(plan.operations.map((op) => `${op.kind} ${op.source!.references!.graphNodeId}`), [
    "state urn:state:order-summary",
    "transition urn:adjacent:summary-delivery",
    "state urn:state:delivery-info"
  ]);
  const forward = plan.operations[1] as TransitionPlanOperation;
  assert.equal(forward.kind, "transition");
  assert.deepEqual([forward.from.id, forward.from.type, forward.to.id, forward.to.type], [
    "urn:state:order-summary", "State", "urn:state:delivery-info", "State"
  ]);
  assert.deepEqual([forward.transition.id, forward.transition.from, forward.transition.to], [
    "urn:adjacent:summary-delivery", "urn:state:order-summary", "urn:state:delivery-info"
  ]);
  assert.deepEqual(forward.effects, []);
  assert.equal("observation" in forward, false);
  assert.equal(forward.interaction.kind, "input");
  assert.deepEqual(forward.interaction.requiredInputModalityProfiles, []);
  assert.deepEqual(forward.interaction.materializations.map((item) => [item.id, item.direction]), [
    ["urn:material:summary-to-delivery:keyboard", "operability:forward"]
  ]);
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
  const [fwd, bwd] = transitions;
  assert.deepEqual([fwd!.from.id, fwd!.to.id, fwd!.transition.from, fwd!.transition.to], [
    "urn:state:order-summary", "urn:state:delivery-info", "urn:state:order-summary", "urn:state:delivery-info"
  ]);
  assert.deepEqual([bwd!.from.id, bwd!.to.id, bwd!.transition.from, bwd!.transition.to], [
    "urn:state:delivery-info", "urn:state:order-summary", "urn:state:delivery-info", "urn:state:order-summary"
  ]);
  assert.ok(fwd!.interaction.kind === "input" && bwd!.interaction.kind === "input");
  assert.deepEqual(fwd!.interaction.materializations.map((item) => [item.id, item.direction]), [
    ["urn:material:summary-to-delivery:keyboard", "operability:forward"]
  ]);
  assert.deepEqual(bwd!.interaction.materializations.map((item) => [item.id, item.direction]), [
    ["urn:material:delivery-to-summary:keyboard", "operability:backward"]
  ]);
  assert.equal("observation" in fwd! || "observation" in bwd!, false);
  assert.deepEqual(roundTrip.operations.map((op) => op.opensEntry), [true, false, false, false, false]);
});

test("a direction lacking an applicable materialization remains unsupported and never reuses the opposite direction", async () => {
  const doc = singleJourneyDoc(
    [{ id: "urn:s:a", type: "State" }, { id: "urn:s:b", type: "State" }],
    [{ id: "urn:adj:ab", type: "AdjacentTransition", from: "urn:s:a", to: "urn:s:b" }],
    [adjacentMaterialization("urn:mat:fwd", "urn:adj:ab", "ujgoperability:forward")],
    { entryState: "urn:s:b", extraEntries: [{ id: "urn:e:a", type: "JourneyEntry", state: "urn:s:a" }] }
  );
  const model = await buildDoc(doc);
  const kernel = createKernel(model);
  const atB = kernel.open({ entry: "urn:e:root" });
  const [backward] = kernel.candidates(atB);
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
  const flow = fromA.nodes.find((node) => node.id === "urn:j:flow")!;
  flow.defaultEntry = "urn:e:a";
  const plan = await compileDoc(fromA);
  assert.deepEqual(plan.operations.map((op) => op.source!.references!.graphNodeId), ["urn:s:a", "urn:adj:ab", "urn:s:b"]);

  // Custom resolver attempting the unmaterialized backward crossing after A -> B is rejected by replay.
  const modelFromA = await buildDoc(withActor(observable(fromA), "urn:j:root"));
  const openedA = createKernel(modelFromA).open({ entry: "urn:e:root" });
  const fwd = createKernel(modelFromA).candidates(openedA)[0]!;
  const afterFwd = createKernel(modelFromA).apply(openedA, fwd);
  const bwd = createKernel(modelFromA).candidates(afterFwd)[0]!;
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
        { id: "urn:s:other", type: "State" }
      ],
      transitions: [
        { id: "urn:adj:comp-other", type: "AdjacentTransition", from: "urn:s:comp", to: "urn:s:other" },
        { id: "urn:t:comp-cmd", type: "Transition", from: "urn:s:comp", to: "urn:s:other", command: "urn:c:go" },
        { id: "urn:t:other-cmd", type: "Transition", from: "urn:s:other", to: "urn:s:comp", command: "urn:c:go" }
      ]
    },
    {
      id: "urn:j:child", type: "Journey", defaultEntry: "urn:e:c1",
      entries: [{ id: "urn:e:c1", type: "JourneyEntry", state: "urn:s:c1" }],
      states: [{ id: "urn:s:c1", type: "State" }]
    },
    { id: "urn:c:go", type: "Command" },
    adjacentMaterialization("urn:mat:from-c1", "urn:adj:comp-other", "ujgoperability:forward", { sourceState: "urn:s:c1" }),
    adjacentMaterialization("urn:mat:from-other", "urn:adj:comp-other", "ujgoperability:backward")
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

  // Missing or invalid adjacency direction fails closed instead of silently becoming backward.
  assert.throws(
    () => lowerStep(model, { kind: "transition", transition: "urn:adj:comp-other" }, ctx),
    invalidDoc(/requires direction operability:forward or operability:backward/)
  );
  assert.throws(
    () => lowerStep(model, { kind: "transition", transition: "urn:adj:comp-other", direction: "sideways" as never }, ctx),
    invalidDoc(/requires direction operability:forward or operability:backward/)
  );
  assert.throws(
    () => lowerStep(model, { kind: "transition", transition: "urn:adj:comp-other", direction: "forward" as never }, ctx),
    invalidDoc(/requires direction operability:forward or operability:backward/)
  );

  // AdjacentTransition leaving a CompositeState without sourceStates is an incomplete instruction.
  assert.throws(
    () => lowerStep(model, { kind: "transition", transition: "urn:adj:comp-other", direction: "operability:forward" }, ctx),
    invalidDoc(/leaving CompositeState urn:s:comp requires active sourceStates/)
  );
  // Empty/mismatched sourceStates fails closed as unsupported (no applicable materialization).
  assert.throws(
    () => lowerStep(model, { kind: "transition", transition: "urn:adj:comp-other", direction: "operability:forward", sourceStates: [] }, ctx),
    unsupported(/no applicable TransitionMaterialization/)
  );
  // Valid sourceStates lowers cleanly with CompositeState from ref.
  const loweredComp = lowerStep(model, {
    kind: "transition", transition: "urn:adj:comp-other", direction: "operability:forward", sourceStates: ["urn:s:c1"]
  }, ctx);
  assert.ok(loweredComp.kind === "transition");
  assert.deepEqual([loweredComp.from.id, loweredComp.from.type, loweredComp.to.id, loweredComp.to.type], [
    "urn:s:comp", "CompositeState", "urn:s:other", "State"
  ]);

  // Existing supported subset of ordinary Transitions is preserved: CompositeState source and adjacency fields fail.
  assert.throws(
    () => lowerStep(model, { kind: "transition", transition: "urn:t:comp-cmd" }, ctx),
    invalidDoc(/Expected urn:s:comp to be State/)
  );
  assert.throws(
    () => lowerStep(model, { kind: "transition", transition: "urn:t:other-cmd", direction: "operability:forward" }, ctx),
    invalidDoc(/Transition instruction cannot specify adjacency direction or sourceStates/)
  );
  assert.throws(
    () => lowerStep(model, { kind: "transition", transition: "urn:t:other-cmd", sourceStates: ["urn:s:other"] }, ctx),
    invalidDoc(/Transition instruction cannot specify adjacency direction or sourceStates/)
  );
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
        { id: "urn:s:intro", type: "State" },
        { id: "urn:s:comp", type: "CompositeState", label: "Work area", subjourneys: ["urn:j:left", "urn:j:right"] },
        { id: "urn:s:ambig", type: "CompositeState", label: "Ambiguous", subjourneys: ["urn:j:ambig"] }
      ],
      transitions: [
        { id: "urn:adj:intro-comp", type: "AdjacentTransition", from: "urn:s:intro", to: "urn:s:comp" },
        { id: "urn:adj:comp-ambig", type: "AdjacentTransition", from: "urn:s:comp", to: "urn:s:ambig" }
      ]
    },
    {
      id: "urn:j:left", type: "Journey", defaultEntry: "urn:e:l1",
      entries: [{ id: "urn:e:l1", type: "JourneyEntry", state: "urn:s:l1" }],
      states: [{ id: "urn:s:l1", type: "State" }, { id: "urn:s:l2", type: "State" }],
      exits: [{ id: "urn:x:left-done", type: "JourneyExit" }],
      transitions: [
        { id: "urn:t:l-move", type: "Transition", from: "urn:s:l1", to: "urn:s:l2", command: "urn:c:left" },
        { id: "urn:t:l-exit", type: "Transition", from: "urn:s:l2", to: "urn:x:left-done", command: "urn:c:left" }
      ]
    },
    {
      id: "urn:j:right", type: "Journey",
      entries: [{ id: "urn:e:r1", type: "JourneyEntry", state: "urn:s:r1" }],
      states: [{ id: "urn:s:r1", type: "State" }]
    },
    {
      id: "urn:j:ambig", type: "Journey",
      entries: [
        { id: "urn:e:am1", type: "JourneyEntry", state: "urn:s:am1" },
        { id: "urn:e:am2", type: "JourneyEntry", state: "urn:s:am2" }
      ],
      states: [{ id: "urn:s:am1", type: "State" }, { id: "urn:s:am2", type: "State" }]
    },
    { id: "urn:c:left", type: "Command" },
    adjacentMaterialization("urn:mat:enter-comp", "urn:adj:intro-comp", "ujgoperability:forward"),
    // Backward leaving Comp: source-specific to urn:s:l1 and urn:s:r1 (two keyboard materializations when both active).
    adjacentMaterialization("urn:mat:leave-from-l1", "urn:adj:intro-comp", "ujgoperability:backward", { sourceState: "urn:s:l1" }),
    adjacentMaterialization("urn:mat:leave-from-r1", "urn:adj:intro-comp", "ujgoperability:backward", { sourceState: "urn:s:r1" }),
    // Forward leaving Comp into ambig: source-specific ONLY to urn:s:l2 (active only after l-move, inapplicable after exit).
    adjacentMaterialization("urn:mat:to-ambig-from-l2", "urn:adj:comp-ambig", "ujgoperability:forward", { sourceState: "urn:s:l2" })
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
  const leaveAtL1 = kernel.candidates(inComp).find((c) => c.edge === "urn:adj:intro-comp" && c.direction === "backward")!;
  const toAmbigAtL1 = kernel.candidates(inComp).find((c) => c.edge === "urn:adj:comp-ambig")!;
  assert.equal(leaveAtL1.supported, true);
  assert.equal(toAmbigAtL1.supported, false);

  // Lowering departure at (l1, r1) retains BOTH keyboard materializations so modality ambiguity handling stays intact.
  const leavePlan = await compileUjgJourneyPlan(doc as unknown as UjgDocument, followEdges({ entry: "urn:e:root", session: tester }, ["urn:adj:intro-comp", "urn:adj:intro-comp"]));
  const leaveOp = leavePlan.operations.filter((op): op is TransitionPlanOperation => op.kind === "transition")[1]!;
  assert.ok(leaveOp.interaction.kind === "input");
  assert.deepEqual(leaveOp.interaction.materializations.map((m) => m.id).sort(), ["urn:mat:leave-from-l1", "urn:mat:leave-from-r1"]);
  // Leaving Comp removes its active descendants and records left's remaining work in scopeLeft.
  assert.ok((leavePlan.source?.references?.scopeLeft as string[]).some((line) => line.includes("urn:t:l-move") && line.includes("left by urn:adj:intro-comp")));

  // 2. Moving left to l2 enables to-ambig (entering ambig fails unsupported because ambig has 2 entries & no defaultEntry).
  const moveLeft = kernel.candidates(inComp).find((c) => c.edge === "urn:t:l-move")!;
  const atL2 = kernel.apply(inComp, moveLeft);
  const toAmbigAtL2 = kernel.candidates(atL2).find((c) => c.edge === "urn:adj:comp-ambig")!;
  assert.equal(toAmbigAtL2.supported, true);
  assert.throws(() => kernel.apply(atL2, toAmbigAtL2), unsupported(/urn:j:ambig: no entry is selected/));

  // 3. Exiting left marks it exited: exited child is excluded from activeSourceStates, so to-ambig (needs l2) is unsupported again!
  const leftExited = exitJourney(atL2, occurrence(atL2, "urn:j:left")!.id, "urn:x:left-done");
  const toAmbigAfterExit = kernel.candidates(leftExited).find((c) => c.edge === "urn:adj:comp-ambig")!;
  assert.equal(toAmbigAfterExit.supported, false);
  // Meanwhile backward leaving Comp STILL works via active sibling r1 (and lowers ONLY urn:mat:leave-from-r1, not l1).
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

test("invocation protection: permitted crossing inside invoked Journey preserves return; suspended source and direct/indirect departure are blocked; sibling is deferred", async () => {
  const doc = withActor(observable(await readFixture(invocationSemanticsUrl)), "urn:j:outer");
  doc["@context"].push(edContext("operability"));
  // Wrap urn:j:site inside an outer CompositeState to test INDIRECT departure across a suspended source too.
  doc.nodes.push({
    id: "urn:j:outer", type: "Journey", defaultEntry: "urn:e:outer",
    entries: [{ id: "urn:e:outer", type: "JourneyEntry", state: "urn:s:outer-frame" }],
    states: [
      { id: "urn:s:outer-frame", type: "CompositeState", label: "Outer", subjourneys: ["urn:j:site"] },
      { id: "urn:s:outer-away", type: "State" }
    ],
    transitions: [{ id: "urn:adj:outer-leave", type: "AdjacentTransition", from: "urn:s:outer-frame", to: "urn:s:outer-away" }]
  });
  const site = doc.nodes.find((node) => node.id === "urn:j:site")!;
  const body = doc.nodes.find((node) => node.id === "urn:j:body")!;
  const footer = doc.nodes.find((node) => node.id === "urn:j:footer")!;
  const dialog = doc.nodes.find((node) => node.id === "urn:j:dialog")!;

  (site.transitions as Json[]).push({ id: "urn:adj:direct-leave", type: "AdjacentTransition", from: "urn:s:page", to: "urn:s:away" });
  (body.transitions as Json[]).push({ id: "urn:adj:on-suspended", type: "AdjacentTransition", from: "urn:s:home-local", to: "urn:s:alt" });
  (footer.transitions as Json[]).push({ id: "urn:adj:sibling", type: "AdjacentTransition", from: "urn:s:footer", to: "urn:s:footer-1" });
  (dialog.states as Json[]).push({ id: "urn:s:dialog-page-2", type: "State" });
  (dialog.transitions as Json[]).push(
    { id: "urn:adj:inside-dialog", type: "AdjacentTransition", from: "urn:s:dialog", to: "urn:s:dialog-page-2" },
    { id: "urn:t:close-from-2", type: "Transition", from: "urn:s:dialog-page-2", to: "urn:x:dialog-closed", command: "urn:c:close" }
  );
  doc.nodes.push(
    ...bothDirections("urn:adj:outer-leave"),
    ...bothDirections("urn:adj:direct-leave"),
    ...bothDirections("urn:adj:on-suspended"),
    ...bothDirections("urn:adj:sibling"),
    ...bothDirections("urn:adj:inside-dialog"),
    // Also add presence observation for the added states.
    { id: "urn:s:outer-away#surface", type: "Surface", graphNode: "urn:s:outer-away" },
    { id: "urn:s:outer-away#binding", type: "ObservationBinding", observeSurface: "urn:s:outer-away#surface", observationEvent: "urn:observation-event:presence", expectedMatchCount: 1, locators: ["urn:s:away#locator"] },
    { id: "urn:s:dialog-page-2#surface", type: "Surface", graphNode: "urn:s:dialog-page-2" },
    { id: "urn:s:dialog-page-2#binding", type: "ObservationBinding", observeSurface: "urn:s:dialog-page-2#surface", observationEvent: "urn:observation-event:presence", expectedMatchCount: 1, locators: ["urn:s:dialog#locator"] }
  );

  const model = await buildDoc(doc);
  const kernel = createKernel(model);
  const open = { entry: "urn:e:outer", select: { "urn:j:body": "urn:e:body-with-local" }, session: tester } as const;
  const started = kernel.open(open);
  const bodyBefore = occurrence(started, "urn:j:body")!;
  assert.ok(kernel.candidates(started).some((c) => c.edge === "urn:adj:on-suspended" && c.supported));

  const invoke = kernel.permittedMoves(started).find((c) => c.edge === "urn:inv:share")!;
  const during = kernel.apply(started, invoke);

  // 1. Suspended source offers no adjacent crossings (absent / not-offered).
  assert.equal(kernel.candidates(during).some((c) => c.edge === "urn:adj:on-suspended"), false);
  assert.equal(kernel.denialFor(during, kernel.candidates(started).find((c) => c.edge === "urn:adj:on-suspended")!)?.kind, "not-offered");

  // 2. Direct AND indirect CompositeState departure across suspended source are unsupported and denied.
  for (const edge of ["urn:adj:direct-leave", "urn:adj:outer-leave"]) {
    const dep = kernel.candidates(during).find((c) => c.edge === edge)!;
    assert.equal(dep.supported, false, `${edge} must be blocked by protectSuspended`);
    assert.match(dep.reason ?? "", /leaving suspended source o\d+ while invocation urn:inv:share \(o\d+\) is active is not supported/);
    assert.equal(kernel.denialFor(during, dep)?.kind, "constraint");
    assert.throws(() => kernel.apply(during, dep), /not permitted while invocation urn:inv:share/);
    assert.throws(
      () => replay(model, { name: "escape-probe" }, [{
        name: "illegal-dep",
        steps: [{ open }, { move: candidateRef(invoke), session: tester }, { move: candidateRef(dep), session: tester }]
      }]),
      unsupported(/Resolver escape-probe proposal illegal-dep: .* is proposed while invocation urn:inv:share/)
    );
  }

  // 3. Unrelated sibling crossing stays supported (not unsupported!), only deferred (constraint denial).
  const sibling = kernel.candidates(during).find((c) => c.edge === "urn:adj:sibling")!;
  assert.equal(sibling.supported, true);
  assert.equal(kernel.permittedMoves(during).some((c) => c.edge === "urn:adj:sibling"), false);
  assert.equal(kernel.denialFor(during, sibling)?.kind, "constraint");
  assert.throws(
    () => replay(model, { name: "sibling-probe" }, [{
      name: "deferred-sibling",
      steps: [{ open }, { move: candidateRef(invoke), session: tester }, { move: candidateRef(sibling), session: tester }]
    }]),
    unsupported(/Resolver sibling-probe proposal deferred-sibling: urn:adj:sibling .* is proposed while invocation urn:inv:share/)
  );

  // 4. Permitted AdjacentTransition INSIDE invoked Journey preserves invokedFrom and legitimate own-exit return!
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
  // After return, the sibling adjacent crossing is permitted again.
  assert.ok(kernel.permittedMoves(returned).some((c) => c.edge === "urn:adj:sibling"));
});

test("StateCollection member AdjacentTransition remains outside the supported subset (discovery-only)", async () => {
  const doc = singleJourneyDoc(
    [{ id: "urn:s:item", type: "State" }],
    [],
    [
      { id: "urn:col:items", type: "StateCollection", memberState: "urn:s:item", memberTransitions: ["urn:adj:neighbors"] },
      { id: "urn:adj:neighbors", type: "AdjacentTransition", from: "urn:s:item", to: "urn:s:item" },
      ...bothDirections("urn:adj:neighbors")
    ]
  );
  const model = await buildDoc(doc);
  const started = activateRoot(model, emptyConfiguration, "urn:e:root").configuration;
  const list = candidates(model, started);
  assert.deepEqual(list.map((c) => [c.rule, c.edge, c.supported]), [["state-collection", "urn:adj:neighbors", false]]);
  assert.throws(() => apply(model, started, list[0]!), /not supported/);
});

test("Scenario progression: A <-> B -> C reaches C; standalone A <-> B terminates; unrelated alternatives stay unresolved", async () => {
  // 1. A <-> B, B -> C walks A -> B -> C without reversing.
  const chain = singleJourneyDoc(
    [{ id: "urn:s:a", type: "State" }, { id: "urn:s:b", type: "State" }, { id: "urn:s:c", type: "State" }],
    [
      { id: "urn:adj:ab", type: "AdjacentTransition", from: "urn:s:a", to: "urn:s:b" },
      { id: "urn:t:bc", type: "Transition", from: "urn:s:b", to: "urn:s:c", command: "urn:c:go" }
    ],
    [{ id: "urn:c:go", type: "Command" }, ...bothDirections("urn:adj:ab")]
  );
  const chainPlan = await compileDoc(chain);
  assert.deepEqual(
    chainPlan.operations.filter((op) => op.kind === "transition").map((op) => op.source!.references!.graphNodeId),
    ["urn:adj:ab", "urn:t:bc"]
  );
  assert.equal(chainPlan.operations.at(-1)?.kind === "state" && chainPlan.operations.at(-1)!.source!.references!.graphNodeId, "urn:s:c");

  // 2. Standalone A <-> B reaches B and terminates as quiescent.
  const pair = singleJourneyDoc(
    [{ id: "urn:s:a", type: "State" }, { id: "urn:s:b", type: "State" }],
    [{ id: "urn:adj:ab", type: "AdjacentTransition", from: "urn:s:a", to: "urn:s:b" }],
    bothDirections("urn:adj:ab")
  );
  const pairModel = await buildDoc(pair);
  const { configuration: pairStart } = activateRoot(pairModel, emptyConfiguration, "urn:e:root");
  const walkedPair = walkWith(pairModel, pairStart, occurrence(pairStart, "urn:j:root")!.vertexOccurrence, defaults);
  assert.deepEqual(walkedPair.moves.map((m) => [m.candidate.edge, m.candidate.direction]), [["urn:adj:ab", "forward"]]);
  assert.equal(walkedPair.endpoint, "quiescent");
  assert.deepEqual(leaves(walkedPair.configuration), ["urn:s:b"]);

  // 3. Adjacent neighbor + forward Transition at A is ambiguous.
  const fork = singleJourneyDoc(
    [{ id: "urn:s:a", type: "State" }, { id: "urn:s:b", type: "State" }, { id: "urn:s:c", type: "State" }],
    [
      { id: "urn:adj:ab", type: "AdjacentTransition", from: "urn:s:a", to: "urn:s:b" },
      { id: "urn:t:ac", type: "Transition", from: "urn:s:a", to: "urn:s:c", command: "urn:c:go" }
    ],
    [{ id: "urn:c:go", type: "Command" }, ...bothDirections("urn:adj:ab")]
  );
  await assert.rejects(compileDoc(fork), unsupported(/Unresolved branch at urn:j:flow \(o\d+\): urn:adj:ab, urn:t:ac/));

  // 4. Ring of three (A <-> B, B <-> C, C <-> A) is ambiguous at the start.
  const ring = singleJourneyDoc(
    [{ id: "urn:s:a", type: "State" }, { id: "urn:s:b", type: "State" }, { id: "urn:s:c", type: "State" }],
    [
      { id: "urn:adj:ab", type: "AdjacentTransition", from: "urn:s:a", to: "urn:s:b" },
      { id: "urn:adj:bc", type: "AdjacentTransition", from: "urn:s:b", to: "urn:s:c" },
      { id: "urn:adj:ca", type: "AdjacentTransition", from: "urn:s:c", to: "urn:s:a" }
    ],
    [...bothDirections("urn:adj:ab"), ...bothDirections("urn:adj:bc"), ...bothDirections("urn:adj:ca")]
  );
  await assert.rejects(compileDoc(ring), unsupported(/Unresolved branch at urn:j:flow \(o\d+\): urn:adj:ab, urn:adj:ca/));

  // 5. Multiple remaining alternatives at B after A <-> B remain unresolved (not suppressed).
  const branchAtB = singleJourneyDoc(
    [{ id: "urn:s:a", type: "State" }, { id: "urn:s:b", type: "State" }, { id: "urn:s:c", type: "State" }, { id: "urn:s:d", type: "State" }],
    [
      { id: "urn:adj:ab", type: "AdjacentTransition", from: "urn:s:a", to: "urn:s:b" },
      { id: "urn:t:bc", type: "Transition", from: "urn:s:b", to: "urn:s:c", command: "urn:c:go" },
      { id: "urn:t:bd", type: "Transition", from: "urn:s:b", to: "urn:s:d", command: "urn:c:go" }
    ],
    [{ id: "urn:c:go", type: "Command" }, ...bothDirections("urn:adj:ab")]
  );
  await assert.rejects(compileDoc(branchAtB), unsupported(/Unresolved branch at urn:j:flow \(o\d+\): urn:t:bc, urn:t:bd/));
});

test("genuine cycles remain detectable and separate edges back to the previous State are never suppressed", async () => {
  // 1. A <-> B, B -> C, C -> A fails with Cycle.
  const triangle = singleJourneyDoc(
    [{ id: "urn:s:a", type: "State" }, { id: "urn:s:b", type: "State" }, { id: "urn:s:c", type: "State" }],
    [
      { id: "urn:adj:ab", type: "AdjacentTransition", from: "urn:s:a", to: "urn:s:b" },
      { id: "urn:t:bc", type: "Transition", from: "urn:s:b", to: "urn:s:c", command: "urn:c:go" },
      { id: "urn:t:ca", type: "Transition", from: "urn:s:c", to: "urn:s:a", command: "urn:c:go" }
    ],
    [{ id: "urn:c:go", type: "Command" }, ...bothDirections("urn:adj:ab")]
  );
  await assert.rejects(compileDoc(triangle), unsupported(/Cycle: urn:adj:ab at urn:j:flow \(o\d+\) returns to a resolution state this Step already had/));

  // 2. A <-> B plus a separate Command-backed Transition B -> A is NOT suppressed (revisits A, then cycles).
  const separateBack = singleJourneyDoc(
    [{ id: "urn:s:a", type: "State" }, { id: "urn:s:b", type: "State" }],
    [
      { id: "urn:adj:ab", type: "AdjacentTransition", from: "urn:s:a", to: "urn:s:b" },
      { id: "urn:t:ba", type: "Transition", from: "urn:s:b", to: "urn:s:a", command: "urn:c:back" }
    ],
    [{ id: "urn:c:back", type: "Command" }, ...bothDirections("urn:adj:ab")]
  );
  await assert.rejects(compileDoc(separateBack), unsupported(/Cycle: urn:adj:ab at urn:j:flow \(o\d+\) returns to a resolution state this Step already had/));

  // 3. Pending required exit-continuation defers a supported AdjacentTransition with a "required" denial.
  const pendingDoc = graphDoc([
    {
      id: "urn:j:root", type: "Journey", defaultEntry: "urn:e:root",
      entries: [{ id: "urn:e:root", type: "JourneyEntry", state: "urn:s:page" }],
      states: [
        { id: "urn:s:page", type: "CompositeState", label: "Page", subjourneys: ["urn:j:left", "urn:j:right"] },
        { id: "urn:s:done", type: "State" }
      ],
      transitions: [{ id: "urn:t:cont", type: "Transition", from: "urn:s:page", fromExit: "urn:x:left", to: "urn:s:done" }]
    },
    {
      id: "urn:j:left", type: "Journey", defaultEntry: "urn:e:l",
      entries: [{ id: "urn:e:l", type: "JourneyEntry", state: "urn:s:l" }],
      states: [{ id: "urn:s:l", type: "State" }],
      exits: [{ id: "urn:x:left", type: "JourneyExit" }],
      transitions: [{ id: "urn:t:l-exit", type: "Transition", from: "urn:s:l", to: "urn:x:left", command: "urn:c:go" }]
    },
    {
      id: "urn:j:right", type: "Journey", defaultEntry: "urn:e:ra",
      entries: [{ id: "urn:e:ra", type: "JourneyEntry", state: "urn:s:ra" }],
      states: [{ id: "urn:s:ra", type: "State" }, { id: "urn:s:rb", type: "State" }],
      transitions: [{ id: "urn:adj:r", type: "AdjacentTransition", from: "urn:s:ra", to: "urn:s:rb" }]
    },
    { id: "urn:c:go", type: "Command" },
    ...bothDirections("urn:adj:r")
  ]);
  const pendingModel = await buildDoc(pendingDoc);
  const pendingKernel = createKernel(pendingModel);
  const pendingStart = pendingKernel.open({ entry: "urn:e:root" });
  const leftExited = exitJourney(pendingStart, occurrence(pendingStart, "urn:j:left")!.id, "urn:x:left");
  const deferredAdj = pendingKernel.candidates(leftExited).find((c) => c.edge === "urn:adj:r")!;
  assert.equal(deferredAdj.supported, true);
  assert.equal(pendingKernel.denialFor(leftExited, deferredAdj)?.kind, "required");
  assert.throws(() => pendingKernel.apply(leftExited, deferredAdj), /not permitted while the required exit continuation urn:t:cont is pending/);
});

test("sibling progression preserves incoming-crossing history; fresh State occurrences permit crossing again without false cycles", async () => {
  // 1. Co-present sibling moves between J1's crossing and next turn do not erase J1's incoming crossing.
  const siblingDoc = graphDoc([
    {
      id: "urn:j:root", type: "Journey", defaultEntry: "urn:e:root",
      entries: [{ id: "urn:e:root", type: "JourneyEntry", state: "urn:s:frame" }],
      states: [{ id: "urn:s:frame", type: "CompositeState", label: "Frame", subjourneys: ["urn:j:left", "urn:j:right"] }]
    },
    {
      id: "urn:j:left", type: "Journey", defaultEntry: "urn:e:la",
      entries: [{ id: "urn:e:la", type: "JourneyEntry", state: "urn:s:la" }],
      states: [{ id: "urn:s:la", type: "State" }, { id: "urn:s:lb", type: "State" }],
      transitions: [{ id: "urn:adj:left", type: "AdjacentTransition", from: "urn:s:la", to: "urn:s:lb" }]
    },
    {
      id: "urn:j:right", type: "Journey", defaultEntry: "urn:e:r1",
      entries: [{ id: "urn:e:r1", type: "JourneyEntry", state: "urn:s:r1" }],
      states: [{ id: "urn:s:r1", type: "State" }, { id: "urn:s:r2", type: "State" }, { id: "urn:s:r3", type: "State" }],
      transitions: [
        { id: "urn:t:r12", type: "Transition", from: "urn:s:r1", to: "urn:s:r2", command: "urn:c:r" },
        { id: "urn:t:r23", type: "Transition", from: "urn:s:r2", to: "urn:s:r3", command: "urn:c:r" }
      ]
    },
    { id: "urn:c:r", type: "Command" },
    ...bothDirections("urn:adj:left"),
    { id: "urn:scenario:main", type: "Scenario" },
    { id: "urn:step:main", type: "Step", scenario: "urn:scenario:main", subject: "urn:s:frame" }
  ]);
  const sibPlan = await compileDoc(siblingDoc);
  assert.deepEqual(
    sibPlan.operations.filter((op) => op.kind === "transition").map((op) => op.source!.references!.graphNodeId),
    ["urn:adj:left", "urn:t:r12", "urn:t:r23"]
  );

  // 2. Fresh occurrence of B (via self-loop B -> B after A <-> B) has no incoming crossing:
  //    resolutionState distinguishes incoming-via-adj from fresh-B (no false cycle) and exposes Unresolved branch at fresh B.
  const freshBySelf = singleJourneyDoc(
    [{ id: "urn:s:a", type: "State" }, { id: "urn:s:b", type: "State" }],
    [
      { id: "urn:adj:ab", type: "AdjacentTransition", from: "urn:s:a", to: "urn:s:b" },
      { id: "urn:t:b-self", type: "Transition", from: "urn:s:b", to: "urn:s:b", command: "urn:c:refresh" }
    ],
    [{ id: "urn:c:refresh", type: "Command" }, ...bothDirections("urn:adj:ab")]
  );
  await assert.rejects(compileDoc(freshBySelf), unsupported(/Unresolved branch at urn:j:flow \(o\d+\): urn:adj:ab, urn:t:b-self/));

  // 3. Fresh occurrence of B via sibling CompositionTransition (B -> C -> B) permits crossing adj backward to A (and A -> D).
  const freshBySibling = graphDoc([
    {
      id: "urn:j:root", type: "Journey", defaultEntry: "urn:e:root",
      entries: [{ id: "urn:e:root", type: "JourneyEntry", state: "urn:s:frame" }],
      states: [{ id: "urn:s:frame", type: "CompositeState", label: "Frame", subjourneys: ["urn:j:ctrl", "urn:j:pages"] }]
    },
    {
      id: "urn:j:ctrl", type: "Journey", defaultEntry: "urn:e:ctrl",
      entries: [{ id: "urn:e:ctrl", type: "JourneyEntry", state: "urn:s:ctrl-0" }],
      states: [
        { id: "urn:s:ctrl-0", type: "State" },
        { id: "urn:s:ctrl-1", type: "State", toEntryTransitions: [{ id: "urn:ct:to-c", type: "CompositionTransition", toEntry: "urn:e:pc", command: "urn:c:go" }] }
      ],
      transitions: [{ id: "urn:t:ctrl-step", type: "Transition", from: "urn:s:ctrl-0", to: "urn:s:ctrl-1", command: "urn:c:go" }]
    },
    {
      id: "urn:j:pages", type: "Journey", defaultEntry: "urn:e:pa",
      entries: [
        { id: "urn:e:pa", type: "JourneyEntry", state: "urn:s:pa" },
        { id: "urn:e:pc", type: "JourneyEntry", state: "urn:s:pc" }
      ],
      states: [{ id: "urn:s:pa", type: "State" }, { id: "urn:s:pb", type: "State" }, { id: "urn:s:pc", type: "State" }],
      transitions: [
        { id: "urn:adj:ab", type: "AdjacentTransition", from: "urn:s:pa", to: "urn:s:pb" },
        { id: "urn:t:cb", type: "Transition", from: "urn:s:pc", to: "urn:s:pb", command: "urn:c:go" }
      ]
    },
    { id: "urn:c:go", type: "Command" },
    ...bothDirections("urn:adj:ab"),
    { id: "urn:scenario:main", type: "Scenario" },
    { id: "urn:step:main", type: "Step", scenario: "urn:scenario:main", subject: "urn:s:frame" }
  ]);
  const freshModel = await buildDoc(freshBySibling);
  const { configuration: freshStart } = activateRoot(freshModel, emptyConfiguration, "urn:e:root");
  // ctrl steps to ctrl-1, pages crosses adj forward to pb (omits reverse), ctrl moves pages to pc, pages moves to fresh pb ->
  // fresh pb has NO incoming crossing so it crosses adj backward to pa, and pa crosses forward again -> Cycle detected only after fresh pb legally crossed backward!
  const step1 = apply(freshModel, freshStart, candidates(freshModel, freshStart).find((c) => c.edge === "urn:adj:ab")!);
  const step2 = apply(freshModel, step1, candidates(freshModel, step1).find((c) => c.edge === "urn:t:ctrl-step")!);
  const step3 = apply(freshModel, step2, candidates(freshModel, step2).find((c) => c.edge === "urn:ct:to-c")!);
  const step4 = apply(freshModel, step3, candidates(freshModel, step3).find((c) => c.edge === "urn:t:cb")!);
  const history = [
    { candidate: candidates(freshModel, freshStart).find((c) => c.edge === "urn:adj:ab")!, before: freshStart, required: false },
    { candidate: candidates(freshModel, step1).find((c) => c.edge === "urn:t:ctrl-step")!, before: step1, required: false },
    { candidate: candidates(freshModel, step2).find((c) => c.edge === "urn:ct:to-c")!, before: step2, required: false },
    { candidate: candidates(freshModel, step3).find((c) => c.edge === "urn:t:cb")!, before: step3, required: false }
  ];
  const progress = occurrenceOnce(step4, permittedMoves(freshModel, step4), history);
  assert.deepEqual(progress.selected.map((c) => [c.edge, c.direction]), [["urn:adj:ab", "backward"]]);
});

test("Stage 7 Scenario guard eligibility composes unchanged after an AdjacentTransition", async () => {
  const doc = singleJourneyDoc(
    [{ id: "urn:s:a", type: "State" }, { id: "urn:s:b", type: "State" }, { id: "urn:s:ok", type: "State" }, { id: "urn:s:err", type: "State" }],
    [
      { id: "urn:adj:ab", type: "AdjacentTransition", from: "urn:s:a", to: "urn:s:b" },
      { id: "urn:t:ok", type: "Transition", from: "urn:s:b", to: "urn:s:ok", command: "urn:c:submit", condition: "urn:cond:ok" },
      { id: "urn:t:err", type: "Transition", from: "urn:s:b", to: "urn:s:err", command: "urn:c:submit", condition: "urn:cond:err" }
    ],
    [
      { id: "urn:c:submit", type: "Command" },
      { id: "urn:cond:ok", type: "Condition" },
      { id: "urn:cond:err", type: "Condition" },
      { id: "urn:set:submit", type: "ConditionalTransitionSet", conditionTransitions: ["urn:t:ok", "urn:t:err"] },
      ...bothDirections("urn:adj:ab")
    ],
    { extraContexts: ["condition"], stepConditions: ["urn:cond:ok"] }
  );
  const plan = await compileDoc(doc);
  assert.deepEqual(
    plan.operations.filter((op) => op.kind === "transition").map((op) => op.source!.references!.graphNodeId),
    ["urn:adj:ab", "urn:t:ok"]
  );
  assert.ok((plan.source?.references?.conditionExcluded as string[]).some((line) => line.includes("urn:t:err")));
});
