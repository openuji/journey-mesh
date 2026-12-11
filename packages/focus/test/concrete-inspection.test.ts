import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

import { loadUjgDocumentGraph, parseUjgDocument } from "@journey-mesh/model-ujg";
import { runJourney } from "@journey-mesh/runner";
import { compileInspectionPath } from "../../model-ujg/src/compile.js";
import { inspectEdCompilation, inspectProjection } from "../../model-ujg/src/inspection.js";
import { replay } from "../../model-ujg/src/planner/replay.js";
import { sameAddress } from "../../model-ujg/src/semantics/concrete.js";
import { createConcreteKernel } from "../../model-ujg/src/semantics/kernel.js";
import type { ConcreteObjective, Witness } from "../../model-ujg/src/semantics/witness.js";
import { edge, file, graph, layout, model } from "../../model-ujg/test/support/concrete-browser.js";
import { readFixture } from "../../model-ujg/test/support/observable.js";
import { examples, formOf, objective, options, optionsOf, resolver, shortcut } from "./support/concrete-inspection.js";

const blockedDumps = JSON.parse(await readFile(new URL("./fixtures/concrete-compilation/blocked.json", import.meta.url), "utf8"));

type Result = ReturnType<typeof examples>["results"][number];
function compiled(result: Result) {
  assert.equal(result.status, "compiled", result.reason);
  assert.ok(result.steps && result.checks && result.matches?.length);
  return result.steps;
}
const movement = (w: Witness) => { assert.equal(w.kind, "movement"); return w; };
const point = (w: Witness) => { assert.equal(w.kind, "checkpoint"); return w; };

for (const revision of ["L1", "L2"] as const) {
  test(`${revision} lowers the selected endpoints, child observations, command, materialization, effect and checks`, async () => {
    const inspection = examples(revision);
    const dump = new URL(`./fixtures/concrete-compilation/${revision}.json`, import.meta.url);
    assert.deepEqual(inspection, JSON.parse(await readFile(dump, "utf8")));
    const { results } = inspection;
    const [neighbor, s, t, continuation, returned, reentry] = results;
    const steps = compiled(neighbor), crossing = steps[1];
    assert.ok(crossing.kind === "transition" && crossing.interaction.kind === "input");
    const direction = revision === "L1" ? "forward" : "backward";
    const claim = movement(crossing.inspection);
    assert.deepEqual([claim.source[0].address, claim.destination?.[0].address, claim.direction], [file("B"), file("C"), direction]);
    assert.deepEqual(crossing.interaction.materializations.map(m => [m.id, m.direction]), [[`urn:m:${direction}`, `operability:${direction}`]]);
    const [child, owner] = point(steps[2].inspection).lineage;
    assert.deepEqual([child.address, child.entry, owner], [optionsOf("C"), "urn:e:options", claim.destination?.[0]]);
    assert.ok("checks" in neighbor);
    assert.deepEqual(neighbor.checks.map(c => [c.target, c.at]), [[crossing.id, steps[2].id]]);
    for (const [result, key] of [[s, "S"], [t, "T"]] as const) {
      const [, jump, observed] = compiled(result);
      assert.ok(jump.kind === "transition");
      assert.deepEqual([movement(jump.inspection).command, jump.observation?.surface.id, jump.effects.map(e => e.id)],
        ["urn:c:go", "urn:surface:go", ["urn:effect:select"]]);
      assert.deepEqual(jump.effects[0].producedRefs, ["urn:artifact:selection"]);
      assert.deepEqual(point(observed.inspection).lineage[0].address, shortcut(key));
    }
    assert.notEqual(movement(compiled(s)[1].inspection).key, movement(compiled(t)[1].inspection).key);

    const chain = compiled(continuation);
    assert.deepEqual(chain.map(s => s.kind), ["state", "transition", "control-flow", "state"]);
    const control = chain[2];
    assert.ok(control.kind === "control-flow");
    assert.deepEqual([control.fromExit?.id, control.toEntry?.id], ["urn:x:next", "urn:e:alternate"]);
    assert.deepEqual(control.effects.map(e => e.id), ["urn:effect:select"]);
    const alternate = point(chain[3].inspection).lineage;
    assert.deepEqual([alternate[0].entry, alternate[1]], ["urn:e:alternate", movement(control.inspection).destination?.[0]]);

    const path = compiled(returned);
    const invoke = movement(path[3].inspection), form = point(path[4].inspection), completion = movement(path[5].inspection);
    assert.deepEqual(form.lineage.map(s => s.address), [formOf("C"), optionsOf("C"), file("C")]);
    assert.deepEqual(completion.returned?.retained, invoke.source);
    assert.equal(completion.returned?.edge, edge("invoke"));
    const resumed = point(path[6].inspection);
    assert.deepEqual([resumed.continuity, resumed.lineage], ["retained", invoke.source]);

    const self = compiled(reentry), initial = point(self[0].inspection).lineage[0], fresh = point(self[2].inspection);
    assert.deepEqual(initial.address, fresh.lineage[0].address);
    assert.notEqual(initial.stay, fresh.lineage[0].stay);
    assert.equal(fresh.continuity, "entered");
  });
}

test("a valid alternative cannot discharge the requested objective; attempts cannot remove it", () => {
  const request = objective("jump", shortcut("B"), shortcut("S"));
  const substitute = { ...resolver, resolve: (input: Parameters<typeof resolver.resolve>[0]) =>
    resolver.resolve({ ...input, objective: { ...request, to: shortcut("T") } }) };
  const altered = { ...options, resolvers: { target: substitute } };
  const get = (input: ReturnType<typeof layout>) => inspectEdCompilation(graph, input, "main", [request], altered);
  const expected = get(layout("L1"));
  assert.deepEqual(expected, blockedDumps.alternateDestination);
  const [unmet] = expected.results;
  assert.equal(unmet.status, "blocked");
  assert.deepEqual(unmet.objective.to, shortcut("S"));
  assert.ok("steps" in unmet);
  assert.deepEqual(point(unmet.steps.at(-1)!.inspection).lineage[0].address, shortcut("T"));
  for (const attempts of [[], [shortcut("B")], [shortcut("T")]]) {
    const preparation = { layout: layout("L1"), attempts };
    assert.deepEqual(get(preparation.layout), expected);
    assert.equal(inspectEdCompilation(graph, preparation.layout, "main", [request], options).results[0].status, "compiled");
  }
});

test("missing child placement or observable destination blocks only the affected request", async () => {
  const input = layout("L1");
  const incomplete = { ...input, regions: input.regions.filter(r => !r.id.startsWith("main/actions/C")) };
  const requests = ["C", "A"].map(key => objective("neighbor", file("B"), file(key)));
  const placement = inspectEdCompilation(graph, incomplete, "main", requests, options);
  assert.deepEqual(placement, blockedDumps.missingPlacement);
  const [missing, reachable] = placement.results;
  assert.equal(missing.status, "blocked");
  assert.match(missing.reason!, /Cannot bind urn:s:options/);
  compiled(reachable);

  const doc = await readFixture(new URL("../../model-ujg/test/fixtures/ed/semantics/concrete-browser.yamlld", import.meta.url));
  const noObservation = await loadUjgDocumentGraph(parseUjgDocument(JSON.stringify({ ...doc, nodes: doc.nodes.filter(n => n.id !== "urn:binding:alternate") })));
  const observation = inspectEdCompilation(noObservation, input, "main", [objective("continue", file("B"), file("C")), requests[1]], options);
  assert.deepEqual(observation, blockedDumps.missingObservation);
  const result = observation.results;
  assert.equal(result[0].status, "blocked");
  assert.match(result[0].reason!, /No state ObservationBinding.*alternate/);
  compiled(result[1]);
});

/** Change one lowered witness while preserving the independently replayed facts. */
function corrupt(request: ConcreteObjective, index: number, change: (w: Witness) => Witness) {
  const path = compileInspectionPath(model, createConcreteKernel(model, layout("L1"), "main"), options, request);
  const altered = path.operations.map((op, i) => i === index ? { ...op, inspection: change(op.inspection) } : op);
  inspectProjection(model, path.replayed, altered, request);
}

const jump = objective("jump", shortcut("B"), shortcut("S"));
test("an alternative address in the movement witness contradicts independent authorization", () => {
  assert.throws(() => corrupt(jump, 1, w => {
    const m = movement(w);
    return { ...m, destination: [{ ...m.destination![0], address: shortcut("T") }, ...m.destination!.slice(1)] };
  }), /Incorrect movement witness/);
});

test("an equivalent member at a fresh stay cannot stand in for the resulting checkpoint", () => {
  assert.throws(() => corrupt(jump, 2, w => {
    const c = point(w);
    return { ...c, lineage: [{ ...c.lineage[0], stay: "another-stay" }] };
  }), /Incorrect checkpoint (identity|placement)/);
});

test("the correct File owner cannot witness an incorrect nested Options address", () => {
  assert.throws(() => corrupt(objective("neighbor", file("B"), file("C")), 2, w => {
    const c = point(w), [child, ...owners] = c.lineage;
    return { ...c, lineage: [{ ...child, address: optionsOf("B") }, ...owners] };
  }), /Incorrect checkpoint placement/);
});

test("the invocation-return witness cannot substitute a fresh stay at the same Options address", () => {
  assert.throws(() => corrupt(objective("done", formOf("C"), optionsOf("C")), 5, w => {
    const m = movement(w), returned = m.returned!;
    return { ...m, returned: { ...returned, retained: [{ ...returned.retained[0], stay: "fresh-stay" }, ...returned.retained.slice(1)] } };
  }), /Incorrect retained invocation-return witness/);
});

async function assertRejectedBeforeAcquisition(input: unknown) {
  const calls: string[] = [];
  const touched = (name: string): never => { calls.push(name); throw new Error(name); };
  await assert.rejects(runJourney({ plan: JSON.parse(JSON.stringify(input)), inputModes: [{ id: "keyboard", selectInputModality: () => touched("select") }],
    environment: { setup: () => touched("acquire") }, executor: { name: "probe", createSession: () => touched("create session") },
    progress: [{ publish: () => touched("progress") }]
  }), /Inspection-only expectations cannot execute/);
  assert.deepEqual(calls, []);
}

test("the runner rejects serialized inspection output and repackaged steps before preflight or acquisition", async () => {
  const inspection = examples("L1");
  await assertRejectedBeforeAcquisition(inspection);
  await assertRejectedBeforeAcquisition({ id: "repackaged", operations: compiled(inspection.results[0]) });
});

test("the runner rejects concrete lowering before inspection projection, including individual operations", async () => {
  const path = compileInspectionPath(model, createConcreteKernel(model, layout("L1"), "main"), options, jump);
  await assertRejectedBeforeAcquisition(path);
  assert.ok(path.operations.length > 0);
  for (const operation of path.operations) await assertRejectedBeforeAcquisition({ id: path.id, operations: [operation] });
});

test("missing observable destination cannot be supplied by the movement's own endpoint", () => {
  const kernel = createConcreteKernel(model, layout("L1"), "main");
  const proposed = resolver.resolve({ model, kernel, objective: jump });
  const partial = { ...kernel, observableLeaves: (configuration: ReturnType<typeof kernel.open>) =>
    kernel.observableLeaves(configuration).filter(leaf => !sameAddress(configuration.stays?.[leaf.vertexOccurrence], jump.to)) };
  const path = replay(model, resolver, proposed, partial);
  const steps = compiled(inspectEdCompilation(graph, layout("L1"), "main", [jump], options).results[0]);
  assert.equal(path.moves[0].atInstruction, undefined);
  assert.throws(() => inspectProjection(model, path, steps.slice(0, -1), jump), /Missing destination checkpoint witness/);
  const before = kernel.open({ entry: "urn:e:shortcut" });
  assert.throws(() => kernel.instruction(before, kernel.permittedMoves(before)[0]), /require an applied movement/);
});
