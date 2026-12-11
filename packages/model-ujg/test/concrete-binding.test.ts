import assert from "node:assert/strict";
import test from "node:test";

import { edge, file, layout, model, row } from "./support/concrete-browser.js";
import { candidateKey } from "../src/semantics/candidates.js";
import { realize, staysOf, verifyBindings, type Layout } from "../src/semantics/concrete.js";
import type { Configuration } from "../src/semantics/configuration.js";
import { createKernel } from "../src/semantics/kernel.js";
import { unauthorized } from "../src/semantics/movement.js";
import { driving, occurrenceOf } from "./support/configurations.js";
import { statedMovement } from "./support/movement.js";

const kernel = createKernel(model);
const { offered, permitted, take } = driving(kernel);
const neighbors = (configuration: Configuration) => offered(configuration, edge("neighbor"));
const destination = (candidate: ReturnType<typeof permitted>) => candidate.concrete!.to;
const occurrence = (configuration: Configuration, journey: string) => occurrenceOf(configuration, "urn:j:" + journey);
const place = (configuration: Configuration, journey: string) => staysOf(configuration)[occurrence(configuration, journey).vertexOccurrence];

const dump = (configuration: Configuration) => ({
  next: configuration.next, journeys: [...configuration.journeys.values()], composites: [...configuration.composites.values()], stays: staysOf(configuration)
});

function open(input: Layout, entry: string, root = "main", openIndex = 0) {
  return realize(model, input, root)({ entry: "urn:s:browser", select: { "urn:j:items": "urn:e:" + entry } }, { proposalIndex: 0, openIndex });
}

for (const [revision, previous, next] of [["L1", "A", "C"], ["L2", "C", "A"]] as const) {
  test(`${revision} selects the expected entry, crosses shared FileRow definitions in both directions and stops at known boundaries`, t => {
    const input = layout(revision);
    const initial = open(input, "file");
    const landing = open(input, "landing");
    const viaLanding = take(landing, edge("files"));
    assert.deepEqual(place(initial, "items"), file("B"));
    assert.deepEqual(place(viaLanding, "items"), file("B"));
    for (const [direction, key, reverse] of [["forward", next, "backward"], ["backward", previous, "forward"]] as const) {
      const found = neighbors(initial).find(c => c.direction === direction)!;
      assert.deepEqual([found.rule, found.supported, found.concrete!.from, destination(found)], ["adjacent", true, file("B"), file(key)]);
      const after = kernel.apply(initial, found);
      if (direction === "forward") t.diagnostic(JSON.stringify({ revision, before: dump(initial), candidates: neighbors(initial), after: dump(after) }));
      assert.equal(occurrence(after, "items").id, occurrence(initial, "items").id);
      assert.notEqual(occurrence(after, "items").vertexOccurrence, found.sourceVertex);
      assert.deepEqual(place(after, "items"), file(key));
      assert.deepEqual(place(after, "actions"), [`main/actions/${key}`, ...row("options", "menu")]);
      assert.deepEqual(neighbors(after).map(c => [c.direction, destination(c)]), [[reverse, file("B")]]);
      const retained = take(after, edge("select"));
      assert.deepEqual(staysOf(retained), staysOf(after));
      assert.deepEqual(place(take(landing, edge("select")), "items"), file("B"));
    }
  });

  test(`${revision} distinguishes directed member choices, same-member re-entry and ordinary entry between collections`, () => {
    const initial = open(layout(revision), "shortcut");
    const self = permitted(initial, edge("self"));
    const fresh = kernel.apply(initial, self);
    assert.deepEqual(place(fresh, "items"), ["main", ...row("shortcut", "B")]);
    assert.notEqual(occurrence(fresh, "items").vertexOccurrence, self.sourceVertex);
    assert.throws(() => kernel.apply(fresh, self), /not offered/);
    const choices = offered(fresh, edge("jump"));
    assert.equal(new Set(choices.map(candidateKey)).size, 2);
    assert.deepEqual(choices.map(c => place(kernel.apply(fresh, c), "items")), ["S", "T"].map(k => ["main", ...row("shortcut", k)]));
    assert.deepEqual(place(take(fresh, edge("open")), "items"), file("B"));
    const returned = take(take(fresh, edge("invoke")), edge("done"));
    assert.deepEqual(staysOf(returned), staysOf(fresh));
  });
}

test("a child exit requires the member continuation and selects its alternate child entry", () => {
  const initial = open(layout("L1"), "file");
  const exited = take(initial, edge("next"));
  assert.equal(place(exited, "actions"), undefined);
  const [continuation] = kernel.permittedMoves(exited);
  assert.deepEqual([continuation.edge, continuation.rule, continuation.required, continuation.child],
    [edge("continue"), "exit-continuation", true, occurrence(exited, "actions").id]);
  const after = kernel.apply(exited, continuation);
  assert.deepEqual(place(after, "items"), file("C"));
  assert.deepEqual(place(after, "actions"), ["main/actions/C", ...row("alternate", "details")]);
  assert.equal(occurrence(after, "actions").entry, "urn:e:alternate");
  const [unmaterialized] = neighbors(after);
  assert.deepEqual([unmaterialized.direction, destination(unmaterialized), unmaterialized.supported], ["backward", file("B"), false]);
  assert.match(unmaterialized.reason!, /no applicable TransitionMaterialization/);
  assert.equal(kernel.completionBlocker(after), undefined);
});

test("missing and empty required relations and unrecognized destinations keep completion blocked", () => {
  for (const reason of ["unknown", "empty", "unrecognized"]) {
    const input = layout("L1");
    const altered = reason === "unrecognized" ? { ...input, regions: input.regions.map(r => r.id !== "main" ? r : { ...r, recognized: r.recognized.filter(([s,k]) => s !== file("C")[1] || k !== "C") }) }
      : { ...input, groups: input.groups.map(g => ({ ...g, relations: g.relations.flatMap(r =>
        r.edge !== edge("continue") ? [r] : reason === "unknown" ? [] : [{ ...r, to: [] }]) })) };
    const exited = take(open(altered, "file"), edge("next"));
    const [blocked] = kernel.permittedMoves(exited);
    assert.equal(blocked.supported, false);
    assert.equal(kernel.completionBlocker(exited)?.kind, "required");
    assert.deepEqual([...kernel.footprint(exited, blocked).writes].sort(), [blocked.source, blocked.child].sort());
    assert.throws(() => kernel.apply(exited, blocked), /not supported/);
    if (reason === "unrecognized") assert.deepEqual(destination(blocked), file("C"));
  }
});

test("invocation returns to the exact nested source or cancels and drops every departed stay", () => {
  const start = open(layout("L1"), "file");
  const atC = kernel.apply(start, neighbors(start).find(c => c.direction === "forward")!);
  const origin = occurrence(atC, "actions");
  const invoked = take(atC, edge("invoke"));
  assert.equal(occurrence(invoked, "form").invokedFrom?.source, origin.vertexOccurrence);
  assert.deepEqual(place(invoked, "form"), ["main/actions/C/dialog", ...row("form", "form")]);
  const returned = take(invoked, edge("done"));
  assert.equal(occurrence(returned, "actions"), origin);
  assert.equal(place(returned, "actions"), place(atC, "actions"));
  assert.deepEqual(staysOf(returned), staysOf(atC));
  const departed = take(invoked, edge("cancel"));
  assert.deepEqual(Object.values(staysOf(departed)), [["main", ...row("home", "start")]]);
  assert.ok(Object.keys(staysOf(invoked)).every(stay => !(stay in staysOf(departed))));
});

test("authorization and candidate lookup reject independently corrupted claims", () => {
  const before = open(layout("L1"), "file");
  const forward = neighbors(before).find(c => c.direction === "forward")!;
  const concrete = forward.concrete!;
  const movement = statedMovement(model, before, forward)!;
  for (const corrupted of [
    { ...forward, concrete: { ...concrete, from: file("B", "other") } },
    { ...forward, concrete: { ...concrete, to: file("A") } },
    { ...forward, concrete: { ...concrete, to: file("C", "other") } },
    { ...forward, concrete: { ...concrete, to: file("B") } },
    { ...forward, direction: "backward" as const }, { ...forward, sourceVertex: "o999" },
    { ...forward, collection: "urn:g:shortcuts" }, { ...forward, collection: undefined }
  ]) {
    assert.match(unauthorized({ model, before, candidate: corrupted }, movement)!, /does not ground/);
    assert.equal(kernel.denialFor(before, corrupted)?.kind, "not-offered");
  }
  for (const other of [open(layout("L2"), "file"), open(layout("L1"), "file", "other"), open(layout("L1"), "file", "main", 1)]) {
    assert.throws(() => kernel.apply(other, forward), /not offered/);
  }
  const changed = kernel.apply(before, forward);
  assert.throws(() => kernel.apply(changed, permitted(before, edge("select"))), /not offered/);
  const exited = take(before, edge("next"));
  const continuation = permitted(exited, edge("continue"));
  const wrongChild = { ...continuation, child: occurrence(exited, "toolbar").id };
  assert.match(unauthorized({ model, before: exited, candidate: wrongChild }, statedMovement(model, exited, continuation)!)!, /does not ground/);
});

test("failed nested binding is atomic and independent postconditions detect plausible wrong members", () => {
  const input = layout("L1");
  const incomplete = { ...input, regions: input.regions.filter(r => !r.id.startsWith("main/actions/C")) };
  const before = open(incomplete, "file");
  const intended = neighbors(before).find(c => c.direction === "forward")!;
  const saved = structuredClone(dump(before));
  assert.throws(() => kernel.apply(before, intended), /Cannot bind urn:s:options/);
  assert.deepEqual(dump(before), saved);
  assert.deepEqual(place(kernel.apply(before, neighbors(before).find(c => c.direction === "backward")!), "items"), file("A"));
  const full = open(input, "file");
  const crossing = neighbors(full).find(c => c.direction === "forward")!;
  const after = kernel.apply(full, crossing);
  assert.ok(after.stays);
  for (const [journey, wrong] of [["items", file("A")], ["actions", place(full, "actions")], ["toolbar", ["other", ...row("tools", "bar")]]] as const) {
    const corrupted = { ...after, stays: { ...staysOf(after), [occurrence(after, journey).vertexOccurrence]: wrong } };
    assert.throws(() => verifyBindings({ model, before: full, candidate: crossing }, statedMovement(model, full, crossing)!, corrupted), /concrete (binding|destination)/);
  }
});

test("successful, stalled, wrong-row and missing physical attempts leave the expected movement intact", () => {
  const expected = layout("L1");
  for (const reached of ["C", "B", "A", undefined]) {
    const preparation = { layout: expected, attempts: reached ? [{ from: file("B"), edge: edge("neighbor"), direction: "forward", reached: file(reached) }] : [] };
    const before = open(preparation.layout, "file");
    const forward = neighbors(before).find(c => c.direction === "forward")!;
    assert.deepEqual(destination(forward), file("C"));
    assert.deepEqual(place(kernel.apply(before, forward), "items"), file("C"));
    for (const attempt of preparation.attempts) {
      const claimed = { ...forward, concrete: { ...forward.concrete!, to: attempt.reached } };
      assert.equal(kernel.denialFor(before, claimed)?.kind, reached === "C" ? undefined : "not-offered");
    }
  }
});

test("handwritten relations require unique, Graph-owned, oriented endpoints and acyclic scopes", () => {
  const input = layout("L1");
  const [files, ...others] = input.groups;
  const [forward] = files.relations;
  for (const [invalid, reason] of [
    [{ ...files, surface: "urn:surface:shortcut" }, /Invalid collection/],
    [{ ...files, keys: ["A", "B", "B"] }, /member keys/],
    [{ ...files, entry: "absent" }, /arrival selection/],
    [{ ...files, relations: [forward, forward] }, /Ambiguous member relation/],
    [{ ...files, relations: [{ ...forward, edge: edge("self") }] }, /does not own/],
    [{ ...files, relations: [{ ...forward, direction: undefined }] }, /stated direction/],
    [{ ...files, relations: [{ ...forward, to: ["absent"] }] }, /Invalid endpoints/]
  ] as const) {
    assert.throws(() => realize(model, { ...input, groups: [invalid, ...others] }, "main"), reason);
  }
  assert.throws(() => realize(model, { ...input, regions: input.regions.map(r => r.id === "main" ? { ...r, owner: file("B") } : r) }, "main"), /Invalid owner/);
  const missing = { ...input, groups: [{ ...files, entry: undefined }, ...others] };
  assert.throws(() => open(missing, "file"), /Cannot bind urn:s:file/);
  const offeredEntry = permitted(open(missing, "landing"), edge("files"));
  assert.equal(offeredEntry.supported, false);
  assert.match(offeredEntry.reason!, /Unresolved concrete entry/);
});

for (const [name, direction, to] of [
  ["jump", undefined, ["S", "B", "T"]],
  ["neighbor", "forward", ["B"]],
  ["neighbor", "backward", ["B"]]
] as const) {
  test(`realization rejects a self-targeting ${direction ?? "directed"} member relation`, () => {
    const input = layout("L1");
    const groups = input.groups.map(group => group.scope !== "main" ? group : {
      ...group, relations: group.relations.map(relation =>
        relation.edge === edge(name) && relation.direction === direction && relation.from === "B" ? { ...relation, to } : relation)
    });
    assert.throws(() => realize(model, { ...input, groups }, "main"), { message: `Invalid endpoints for ${edge(name)}` });
  });
}

test("a realization pins the handwritten facts before its first open", () => {
  const input = structuredClone(layout("L1"));
  const start = realize(model, input, "main");
  Object.assign(input.groups[0], { entry: "A", relations: [] });
  const before = start({ entry: "urn:e:file" });
  assert.deepEqual(place(before, "items"), file("B"));
  assert.deepEqual(neighbors(before).map(destination), [file("A"), file("C")]);
});
