import assert from "node:assert/strict";
import test from "node:test";

import { lowerStep } from "../src/lowering/lower.js";
import type { ModelStep } from "../src/modules/scenario.js";
import type { UjgModel } from "../src/model/model.js";
import type { RepresentationInput } from "../src/representation.js";
import { fileMember } from "./support/concrete.js";
import { loadUjgDocumentGraph } from "../src/imports.js";
import { createKernel } from "../src/planner/kernel.js";
import type { CandidateRef } from "../src/planner/resolver.js";
import { scenarioAuthority } from "../src/planner/authority.js";
import { replay } from "../src/planner/replay.js";
import { candidateRef } from "../src/graph/candidates.js";
import { scenarioResolver } from "../src/planner/resolvers/scenario/resolve.js";
import { scenarioMemberOptions } from "../src/planner/resolvers/scenario/members.js";
import { buildUjgModel } from "../src/versions/ed/build.js";
import { concreteFiles, fileRepresentation, memberOptions } from "./support/concrete.js";

async function resolved(order?: readonly string[]) {
  const model = buildUjgModel(await loadUjgDocumentGraph(concreteFiles));
  return resolveModel(model, fileRepresentation(order));
}

function resolveModel(model: UjgModel, representation: RepresentationInput) {
  const kernel = createKernel(model, representation);
  const authority = scenarioAuthority(model, undefined, undefined, scenarioMemberOptions(model, memberOptions));
  const resolver = scenarioResolver({}, authority);
  const proposals = resolver.resolve({ model, kernel });
  return { model, kernel, authority, resolver, proposals, result: replay(model, resolver, proposals, kernel, authority) };
}

for (const order of [["a", "b", "c"], ["c", "a", "b"], ["c", "b", "a"]]) {
  test(`production resolution traverses from ${order[0]} to file b, then Rename, enters its form and returns (${order.join(",")})`, async () => {
    const { model, result } = await resolved(order);
    const moves = result.instructions.map((item) => item.instruction).filter((item) => item.kind === "transition");
    assert.equal(moves[0]!.from.member, order[0]);
    assert.equal(moves.find((item) => item.selectedEntry)?.selectedEntry, "urn:e:edit-b");
    const row = model.graph.stateCollections.get("urn:collection:files")!.member;
    assert.equal(moves.filter((item) => item.to.vertex === row).at(-1)!.to.member, "b");
    assert.ok(moves.some((item) => item.from.member === "delete" && item.to.member === "rename"));
    const returned = result.moves.find((item) => item.invocationReturn);
    assert.equal(returned!.edge, "urn:t:submit");
    assert.equal(returned!.invocationReturn!.sourceCurrent, true);
    // Replay refuses nothing of a member: lowering says that it cannot yet execute one (see representation.test.ts).
    assert.deepEqual(result.executionProblems, []);
    assert.equal(new Set(result.instructions.filter((item) => item.instruction.kind === "state").map((item) => item.instruction.kind === "state" ? item.instruction.vertex : "")).has("urn:s:option"), true);
  });
}

test("independent replay rejects stale stays, wrong members, wrong scopes, selected entries and arrival selections", async () => {
  const { model, kernel, authority, resolver, proposals } = await resolved();
  const original = proposals[0]!;
  const index = original.steps.findIndex((step) => "move" in step);
  const moving = original.steps[index]!;
  assert.ok("move" in moving);
  const corruptions = [
    { ...moving.move, from: { ...moving.move.from, vertexOccurrence: "o9999" } },
    { ...moving.move, from: { ...moving.move.from, member: "wrong" } },
    { ...moving.move, targetMember: { ...moving.move.targetMember!, scope: [{ journey: "urn:j:files" }] } },
    { ...moving.move, toEntry: "urn:e:edit-a" },
    { ...moving.move, arrivals: [{ ...moving.move.targetMember!, key: "unused" }] }
  ];
  for (const move of corruptions) {
    const steps = original.steps.map((step, position) => position === index ? { ...moving, move } : step);
    assert.throws(() => replay(model, resolver, [{ ...original, steps }], kernel, authority), /not a current supported candidate/);
  }
  const submit = original.steps.find((step) => "move" in step && step.move.edge === "urn:t:submit");
  assert.ok(submit && "move" in submit);
  assert.equal(submit.move.from.member, undefined);
  // The last two can only come from an extension that is not type-checked: the stay is never completed for it.
  const { from, ...unplaced } = submit.move;
  const { scope: _scope, ...unscoped } = from;
  for (const move of [{ ...submit.move, from: { ...from, scope: [{ journey: "urn:j:edit" }] } }, { ...unplaced, from: unscoped }, unplaced]) {
    const steps = original.steps.map((step) => step === submit ? { ...submit, move: move as CandidateRef } : step);
    assert.throws(() => replay(model, resolver, [{ ...original, steps }], kernel, authority), /not a current supported candidate/);
  }
  const selectedIndex = original.steps.findIndex((step) => "move" in step && step.move.edge === "urn:t:edit");
  const selected = original.steps[selectedIndex]!;
  assert.ok("move" in selected);
  const wrongEntry = original.steps.map((step, index) => index === selectedIndex ? { ...selected, move: { ...selected.move, toEntry: "urn:e:edit-a" } } : step);
  assert.throws(() => replay(model, resolver, [{ ...original, steps: wrongEntry }], kernel, authority), /not a current supported candidate/);
  const open = kernel.open({ entry: "urn:e:app" });
  const candidate = kernel.permittedMoves(open).find((item) => item.direction === "forward" && item.targetMember?.key === "b")!;
  assert.deepEqual(candidateRef(candidate).from, candidate.from);
});

test("unresolved fixture selections and unreachable references have meaningful diagnostics", async () => {
  const model = buildUjgModel(await loadUjgDocumentGraph(concreteFiles));
  assert.throws(() => scenarioMemberOptions(model, { members: { "urn:missing": "urn:fixture:locator:file-b" } }), /unknown StateCollection/);
  assert.throws(() => scenarioMemberOptions(model, { members: { "urn:collection:files": "urn:missing" } }), /unknown locator/);
  const representation = fileRepresentation();
  const kernel = createKernel(model, { structure: representation.structure });
  // Nothing recognized is no absence: the resolver reports the recognition it needs, and never a failure.
  const [proposal] = scenarioResolver().resolve({ model, kernel, options: memberOptions });
  assert.deepEqual([proposal!.frontier?.kind, proposal!.frontier?.kind === "objective" && proposal!.frontier.collection], ["objective", "urn:collection:files"]);
});

test("recognized absence reports disagreement while retaining the expected concrete movement", async () => {
  const model = buildUjgModel(await loadUjgDocumentGraph(concreteFiles));
  const supplied = fileRepresentation();
  const recognition = supplied.recognition!.map((item) => item.collection === "urn:collection:files" ? { ...item, complete: true, members: item.members.filter((member) => member.key !== "b") } : item);
  const kernel = createKernel(model, { ...supplied, recognition });
  const candidate = kernel.candidates(kernel.open({ entry: "urn:e:app" })).find((item) => item.targetMember?.key === "b");
  assert.ok(candidate?.resolvable);
  assert.ok(kernel.representation.disagreements.some((line) => line.includes("Expected member b")));
});


test("backward traversal reaches the fixture member from the last row", async () => {
  const model = buildUjgModel(await loadUjgDocumentGraph(concreteFiles));
  const supplied = fileRepresentation();
  const representation = { ...supplied, structure: { ...supplied.structure, arrivals: supplied.structure!.arrivals!.map((arrival) => arrival.entry === "urn:e:files" ? { ...arrival, members: [fileMember("c")] } : arrival) } };
  const { result } = resolveModel(model, representation);
  assert.equal(result.instructions.find((item) => item.instruction.kind === "transition")!.instruction.kind, "transition");
  assert.equal(result.moves[0]!.edge, "urn:t:row-border");
  const instruction = result.instructions.find((item) => item.instruction.kind === "transition")!.instruction;
  assert.ok(instruction.kind === "transition");
  assert.equal(instruction.direction, "backward");
  assert.equal(instruction.from.member, "c");
  assert.equal(instruction.to.member, "b");
});

test("cancel returns to the same scoped Rename member and inherited observable intentions still resolve", async () => {
  const original = buildUjgModel(await loadUjgDocumentGraph(concreteFiles));
  const step = original.scenario.steps.get("urn:step:rename")!;
  const model = { ...original, scenario: { ...original.scenario, steps: new Map([[step.id, { ...step, conditions: ["urn:condition:rename", "urn:condition:cancel"] }]]) } };
  const { result } = resolveModel(model, fileRepresentation());
  assert.equal(result.moves.find((move) => move.invocationReturn)!.edge, "urn:t:cancel");
  assert.equal(result.moves.find((move) => move.invocationReturn)!.invocationReturn!.position!.member, "rename");
  const inner = { ...step, scenario: "urn:scenario:inner", conditions: ["urn:condition:submit"] };
  const outer = { id: "urn:step:outer", scenario: "urn:scenario:rename", subject: "urn:scenario:inner", subjectKind: "scenario" as const, conditions: ["urn:condition:rename"] };
  const inherited = { ...original, scenario: {
    scenarios: new Map([["urn:scenario:rename", { id: "urn:scenario:rename", steps: [outer.id] }], ["urn:scenario:inner", { id: "urn:scenario:inner", steps: [inner.id] }]]),
    steps: new Map<string, ModelStep>([[outer.id, outer], [inner.id, inner]])
  } };
  assert.ok(resolveModel(inherited, fileRepresentation()).result.moves.some((move) => move.edge === "urn:t:edit"));
});

test("ambiguous matching and unreachable fixture objectives fail without assigning member identities", async () => {
  const model = buildUjgModel(await loadUjgDocumentGraph(concreteFiles));
  const supplied = fileRepresentation();
  const recognition = supplied.recognition!.map((item) => item.collection === "urn:collection:files" ? { ...item, members: item.members.map((member) => ({ ...member, matches: { "urn:fixture:locator:file-b": true } })) } : item);
  assert.throws(() => resolveModel(model, { ...supplied, recognition }), /Ambiguous member requirement/);
  const movements = supplied.structure!.movements!.filter((item) => item.transition !== "urn:t:row-border");
  assert.throws(() => resolveModel(model, { ...supplied, structure: { ...supplied.structure, movements } }), /Unreachable member requirement.*no authorized movement/);
});

test("a Step at a CompositeState member follows its authorized concrete stays through several members", async () => {
  const original = buildUjgModel(await loadUjgDocumentGraph(concreteFiles));
  const step = original.scenario.steps.get("urn:step:rename")!;
  const model = { ...original, scenario: { ...original.scenario, steps: new Map([[step.id, { ...step, subject: "urn:s:row" }]]) } };
  const { result } = resolveModel(model, fileRepresentation(["c", "a", "b"]));
  assert.equal(result.moves.filter((move) => move.edge === "urn:t:row-border").length, 2);
  assert.ok(result.moves.some((move) => move.invocationReturn?.position?.scope.at(-2)?.member?.key === "b"));
});

test("a required continuation selects the requested concrete destination before optional work", async () => {
  const { graphOf } = await import("./support/graph.js");
  const { modelWith } = await import("./support/model.js");
  const graph = graphOf({
    "urn:j:app": { entries: { "urn:e:app": "urn:s:frame" }, composites: { "urn:s:frame": ["urn:j:files"] } },
    "urn:j:files": { entries: { "urn:e:files": "urn:s:row" }, composites: { "urn:s:row": ["urn:j:item"] } },
    "urn:j:item": { entries: { "urn:e:item": "urn:s:item" }, states: { "urn:s:item": {} }, exits: ["urn:x:done"], transitions: { "urn:t:finish": { from: "urn:s:item", to: "urn:x:done" } } }
  }, { collections: { "urn:collection:files": { member: "urn:s:row", memberTransitions: { "urn:t:next": { from: "urn:s:row", to: "urn:s:row", fromExit: "urn:x:done" } } } } });
  const step = { id: "urn:step", scenario: "urn:scenario", subject: "urn:s:frame", subjectKind: "composite" as const, conditions: [] };
  const model = modelWith({ graph,
    scenario: { scenarios: new Map([["urn:scenario", { id: "urn:scenario", steps: [step.id] }]]), steps: new Map([[step.id, step]]) },
    observability: { locators: new Map([["urn:fixture:locator:file-b", { id: "urn:fixture:locator:file-b", kind: "custom" as const }]]) },
    surface: { personas: new Map([["urn:p", { id: "urn:p", touchpoints: ["urn:tp"] }]]), touchpoints: new Map([["urn:tp", { id: "urn:tp", journeys: ["urn:j:app"] }]]) }
  });
  const members = ["a", "b", "c"].map(fileMember);
  const scope = members[0]!.scope;
  const { result } = resolveModel(model, { structure: {
    arrivals: [{ entry: "urn:e:files", scope, members: [members[0]!] }],
    movements: [
      { source: { scope, vertex: "urn:s:row", member: "a" }, transition: "urn:t:next", destinations: members.slice(1) },
      { source: { scope, vertex: "urn:s:row", member: "c" }, transition: "urn:t:next", destinations: [] }
    ]
  }, recognition: [{ collection: "urn:collection:files", scope, complete: true, members: members.map(({ key }) => ({ key, matches: { "urn:fixture:locator:file-b": key === "c" } })) }] });
  assert.deepEqual(result.moves.map((move) => move.edge), ["urn:t:finish", "urn:t:next", "urn:t:finish"]);
  const required = result.instructions.find((item) => item.instruction.kind === "control-flow")!.instruction;
  assert.ok(required.kind === "control-flow");
  assert.equal(required.to.member, "c");
});

test("the edit form, its observation and its exit all retain the scope of the Rename action on file b", async () => {
  const { model, result } = await resolved();
  const instructions = result.instructions.map((planned) => planned.instruction);
  const edit = instructions.find((item) => item.kind === "transition" && item.transition === "urn:t:edit");
  const form = instructions.find((item) => item.kind === "state" && item.vertex === "urn:s:edit");
  const submit = instructions.find((item) => item.kind === "transition" && item.transition === "urn:t:submit");
  assert.ok(edit?.kind === "transition" && form?.kind === "state" && submit?.kind === "transition");
  assert.deepEqual(form.scope.flatMap((part) => part.member?.key ?? []), ["b", "rename"]);
  assert.equal(form.member, undefined);
  assert.throws(() => lowerStep(model, form, { sequence: 0, actorId: "urn:persona", touchpointId: "urn:touchpoint", entry: "urn:e:edit-b", references: {} }), /member-specific execution information/);
  assert.deepEqual(edit.to.scope, form.scope);
  assert.deepEqual(submit.from.scope, form.scope);
  assert.equal(submit.from.vertexOccurrence, form.vertexOccurrence);
  assert.deepEqual(submit.to.scope, form.scope);
});
