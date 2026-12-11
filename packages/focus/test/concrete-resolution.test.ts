import assert from "node:assert/strict";
import test from "node:test";

import { candidateRef, type Candidate, type OpenPosition, type ProposedStep, type Resolver } from "@journey-mesh/model-ujg/extension";
import { replay } from "../../model-ujg/src/planner/replay.js";
import { occurrenceOnce } from "../../model-ujg/src/planner/resolvers/scenario/progression.js";
import { walk } from "../../model-ujg/src/planner/resolvers/scenario/resolve.js";
import { roundRobin } from "../../model-ujg/src/planner/resolvers/scenario/scheduling.js";
import { sameAddress, type Address } from "../../model-ujg/src/semantics/concrete.js";
import { asKernelView, createConcreteKernel, verifyInvocations } from "../../model-ujg/src/semantics/kernel.js";
import { statedMovement } from "../../model-ujg/test/support/movement.js";
import { edge, file, layout, model, row } from "../../model-ujg/test/support/concrete-browser.js";
import { focusInvocationsResolver } from "../src/invocations.js";
import { findPath, searchKey, type PathResult } from "../src/search.js";

const session = { personaId: "urn:p:browser", touchpointId: "urn:tp:browser" };
const limits = { maxDepth: 10, maxConfigurations: 100 };
const openFile = { entry: "urn:e:file" };
const openShortcut = { entry: "urn:e:shortcut" };
const witness = (result: PathResult) => { assert.ok("found" in result, JSON.stringify(result)); return result.found; };
const matches = (movement: Pick<Candidate, "concrete">, expected: Address) => sameAddress(movement.concrete?.to, expected);
const moveStep = (candidate: Candidate) => ({ session, move: candidateRef(candidate) });

/** The testing objective is supplied separately from either the proposal or replay. */
function reach(expected: Address, open = openFile): Resolver {
  return { name: "reach", resolve(input) {
    const path = findPath(input, { session, open }, step => matches(step.candidate, expected), limits);
    return [{ name: "reach member", steps: witness(path) }];
  } };
}

for (const [revision, direction] of [["L1", "forward"], ["L2", "backward"]] as const) {
  test(`${revision} resolves File C and independently replays the concrete reference`, t => {
    const input = layout(revision), resolver = reach(file("C"));
    const kernel = createConcreteKernel(model, input, "main");
    const proposed = resolver.resolve({ model, kernel: asKernelView(kernel) });
    const output = replay(model, resolver, structuredClone(proposed), createConcreteKernel(model, structuredClone(input), "main"));
    assert.deepEqual(proposed[0].steps.map(step => "move" in step ? [step.move.edge, step.move.direction] : "open" in step && step.open.entry),
      [openFile.entry, [edge("neighbor"), direction]]);
    assert.equal(output.moves.length, 1);
    assert.ok(matches(output.moves[0], file("C")));
    t.diagnostic(JSON.stringify({ revision, proposed, replay: output.moves.map(m => ({ edge: m.edge, concrete: m.concrete })) }));
  });

  test(`${revision} searches through all three FileRow instances and resumes the exact Options stay`, () => {
    const kernel = createConcreteKernel(model, layout(revision), "main");
    const initial = kernel.open(openFile);
    const neighbors = kernel.permittedMoves(initial).filter(c => c.direction);
    assert.equal(new Set([initial, ...neighbors.map(c => kernel.apply(initial, c))].map(c => searchKey(c, false))).size, 3);
    for (const key of ["A", "B", "C"]) {
      const expected: Address = [`main/actions/${key}`, ...row("options", "menu")];
      const result = findPath({ model, kernel }, { open: openFile, session }, step => {
        const resumed = step.invocationReturn?.source;
        return !!resumed && sameAddress(step.after.stays?.[resumed], expected);
      }, limits);
      const output = replay(model, { name: "return" }, [{ name: key, steps: witness(result) }], kernel);
      const [invoking, returning] = output.moves.slice(-2);
      assert.deepEqual([invoking.edge, returning.edge], [edge("invoke"), edge("done")]);
      assert.deepEqual(invoking.concrete?.from, expected);
      assert.deepEqual(returning.invocationReturn, { edge: invoking.edge, source: invoking.sourceVertex, exit: "urn:x:done", sourceCurrent: true });
    }
  });
}

test("a second valid directed destination replays as itself and cannot fulfill the first objective", () => {
  const kernel = createConcreteKernel(model, layout("L1"), "main");
  const expected: Address = ["main", ...row("shortcut", "S")];
  const resolver = reach(expected, openShortcut);
  const [proposal] = resolver.resolve({ model, kernel });
  const [s, t] = kernel.candidates(kernel.open(openShortcut)).filter(c => c.edge === edge("jump"));
  assert.notDeepEqual(candidateRef(s), candidateRef(t));
  assert.ok(matches(replay(model, resolver, [proposal], kernel).moves[0], expected));
  const substituted = { ...proposal, steps: [proposal.steps[0], moveStep(t)] };
  const actual = replay(model, resolver, [substituted], kernel).moves[0];
  assert.ok(matches(actual, ["main", ...row("shortcut", "T")]));
  assert.equal(matches(actual, expected), false);
});

test("replay reconstructs the pin and logical open and requires exactly one current supported movement", () => {
  const input = layout("L1"), kernel = createConcreteKernel(model, input, "main");
  const open = { open: { ...openShortcut, session } };
  const self = (position?: OpenPosition) => moveStep(kernel.candidates(kernel.open(open.open, position)).find(c => c.edge === edge("self"))!);
  const first = self(), second = self({ proposalIndex: 0, openIndex: 1 }), next = self({ proposalIndex: 1, openIndex: 0 });
  const result = (steps: readonly ProposedStep[], replayKernel = kernel) => replay(model, { name: "probe" }, [{ name: "same", steps }], replayKernel);
  result([open, first, open, second]);
  assert.throws(() => result([open, first, first]), /not a current supported candidate/);
  const fakePosition = { open: { ...open.open, proposalIndex: 0, openIndex: 0 } };
  assert.throws(() => result([open, fakePosition, first]), /not a current supported candidate/);
  assert.throws(() => result([open, next]), /not a current supported candidate/);
  const proposal = { name: "same", steps: [open, first] };
  assert.throws(() => replay(model, { name: "probe" }, [proposal, proposal], kernel), /not a current supported candidate/);
  replay(model, { name: "probe" }, [proposal, { ...proposal, steps: [open, next] }], kernel);
  const { concreteKey, ...abstractRef } = first.move;
  assert.ok(concreteKey);
  assert.throws(() => result([open, { session, move: abstractRef }]), /not a current supported candidate/);
  const changed = { ...layout("L2"), revision: input.revision };
  const forged = { open: { ...open.open, revision: input.revision, arrival: kernel.candidates(kernel.open(open.open))[0].concrete!.arrival } };
  assert.throws(() => result([forged, first], createConcreteKernel(model, changed, "main")), /not a current supported candidate/);
  const otherGraph = { ...model, commands: new Map(model.commands).set("urn:c:other", { id: "urn:c:other" }) };
  assert.throws(() => result([open, first], createConcreteKernel(otherGraph, input, "main")), /not a current supported candidate/);
  assert.throws(() => result([open, first], { ...kernel, candidates: c => [...kernel.candidates(c), ...kernel.candidates(c)] }), /ambiguous movement reference/);
  const wrongSession = { ...session, personaId: "urn:other" };
  assert.throws(() => result([{ open: { ...open.open, session: wrongSession } }]), /assigned to/);
});

test("search completes a required continuation and replay rejects a path that skips it", () => {
  const kernel = createConcreteKernel(model, layout("L1"), "main");
  const steps = witness(findPath({ model, kernel }, { open: openFile, session }, s => s.candidate.edge === edge("next"), limits));
  const [exiting, continuation] = replay(model, { name: "continuation" }, [{ name: "child exit", steps }], kernel).moves;
  assert.deepEqual([exiting.edge, continuation.edge, continuation.concrete?.to], [edge("next"), edge("continue"), file("C")]);
  assert.throws(() => replay(model, { name: "probe" }, [{ name: "pending", steps: steps.slice(0, -1) }], kernel), /required/);
  const before = kernel.open(openFile);
  const after = kernel.apply(before, kernel.permittedMoves(before).find(c => c.edge === edge("next"))!);
  const unsupported = kernel.candidates(after).find(c => c.direction === "backward" && !c.supported)!;
  assert.throws(() => replay(model, { name: "probe" }, [{ name: "unsupported", steps: [...steps.slice(0, -1), moveStep(unsupported)] }], kernel), /not a current supported candidate/);
  const denied = kernel.candidates(after).find(c => c.direction === "forward" && c.supported)!;
  assert.throws(() => replay(model, { name: "probe" }, [{ name: "skip", steps: [...steps.slice(0, -1), moveStep(denied)] }], kernel), /required/);
});

test("an unresolved nested region blocks only the affected movements, while semantic defects propagate", () => {
  const input = layout("L1");
  const incomplete = { ...input, regions: input.regions.filter(r => !r.id.startsWith("main/actions/C")) };
  const kernel = createConcreteKernel(model, incomplete, "main");
  const run = (key: string) => findPath({ model, kernel }, { open: openFile, session }, step => matches(step.candidate, file(key)), limits);
  const missed = run("C");
  assert.ok("blocked" in missed);
  assert.deepEqual(missed.truncated, []);
  assert.ok(missed.blocked.some(b => b.edge === edge("neighbor") && b.kind === "unsupported" && matches(b, file("C")) && /Cannot bind urn:s:options/.test(b.detail)));
  assert.equal(witness(run("A")).length, 2);
  const before = kernel.open(openFile);
  assert.ok(before.stays);
  const from = kernel.candidates(before).find(c => c.direction === "forward")!;
  const corrupt = { ...before, stays: { ...before.stays, [from.sourceVertex]: ["main", ...row("shortcut", "B")] as Address } };
  const defective = { ...kernel, open: () => corrupt };
  assert.throws(() => findPath({ model, kernel: defective }, { open: openFile, session }, () => false, limits), /Concrete address does not belong|does not ground|Incorrect concrete/);
  const owner = { ...before, stays: { ...before.stays, [from.sourceVertex]: file("missing") } };
  const childExit = kernel.permittedMoves(owner).find(c => c.edge === edge("next"))!;
  assert.throws(() => kernel.apply(owner, childExit), /Unrecognized address for bound stay/);
});

test("a defective invocation return propagates out of search with its kernel diagnostic", () => {
  const kernel = createConcreteKernel(model, layout("L1"), "main");
  const defective = { ...kernel, apply(before: ReturnType<typeof kernel.open>, candidate: Candidate) {
    if (candidate.edge !== edge("done")) return kernel.apply(before, candidate);
    // A broken return leaves the invoked Journey present.
    return verifyInvocations({ model, before, candidate }, statedMovement(model, before, candidate)!, before);
  } };
  assert.throws(() => findPath({ model, kernel: defective }, { open: openShortcut, session }, () => false, limits), /would preserve invocation/);
});

test("same-member re-entry consumes no new search state, and physical attempts do not change a witness", () => {
  const input = layout("L1"), kernel = createConcreteKernel(model, input, "main");
  const initial = kernel.open(openShortcut);
  const self = kernel.candidates(initial).find(c => c.edge === edge("self"))!;
  assert.equal(searchKey(kernel.apply(initial, self), false), searchKey(initial, false));
  const miss = findPath({ model, kernel }, { session, open: openShortcut }, () => false, limits);
  assert.ok("blocked" in miss);
  assert.deepEqual(miss.truncated, []);
  const resolver = reach(file("C"));
  const expected = resolver.resolve({ model, kernel });
  for (const attempts of [[], [file("B")], [file("A")], [file("C")]]) {
    const prepared = { layout: input, attempts };
    const pinned = createConcreteKernel(model, prepared.layout, "main");
    const proposed = resolver.resolve({ model, kernel: pinned });
    assert.deepEqual(proposed, expected);
    assert.ok(matches(replay(model, resolver, proposed, pinned).moves[0], file("C")));
  }
});

test("Scenario progression omits only the opposite crossing back to the actual incoming member", () => {
  const input = layout("L1");
  const fork = { ...input, groups: input.groups.map(g => ({ ...g, relations: g.relations.map(r =>
    r.edge === edge("neighbor") && r.direction === "backward" && r.from === "C" ? { ...r, to: ["B", "A"] } : r) })) };
  const kernel = createConcreteKernel(model, fork, "main");
  const before = kernel.open(openFile);
  const crossing = kernel.permittedMoves(before).find(c => c.direction === "forward")!;
  const after = kernel.apply(before, crossing);
  const possible = kernel.permittedMoves(after).filter(c => c.direction === "backward");
  const progress = occurrenceOnce(after, possible, [{ before, candidate: crossing, required: false }]);
  assert.deepEqual(progress.selected.map(c => c.concrete?.to), [file("A")]);
  assert.equal(progress.omitted.length, 1);
});

test("the existing invocation resolver independently replays its concrete return witness", () => {
  const kernel = createConcreteKernel(model, layout("L1"), "main");
  const proposals = focusInvocationsResolver.resolve({ model, kernel, selection: "urn:j:items" });
  const output = replay(model, focusInvocationsResolver, proposals, kernel);
  const invoking = output.moves.find(c => c.edge === edge("invoke"))!;
  assert.deepEqual(invoking.concrete?.from, ["main", ...row("shortcut", "B")]);
  assert.equal(output.moves.at(-1)?.invocationReturn?.source, invoking.sourceVertex);
});

test("the Scenario cycle check lets an oriented walk visit successive instances of the same FileRow", () => {
  const input = layout("L1");
  const groups = input.groups.map(g => g.collection === "urn:g:files" ? { ...g, entry: "A" } : g);
  const kernel = createConcreteKernel(model, { ...input, groups }, "main");
  const before = kernel.open(openFile);
  const items = [...before.journeys.values()].find(j => j.journey === "urn:j:items")!;
  const result = walk(model, before, items.id, {
    progression: (configuration, candidates, history) => occurrenceOnce(configuration, candidates.filter(c => c.direction === "forward"), history),
    scheduling: roundRobin
  }, 4, kernel);
  assert.equal(result.endpoint, "quiescent");
  assert.deepEqual(result.moves.map(move => move.candidate.concrete?.to), [file("B"), file("C")]);
});
