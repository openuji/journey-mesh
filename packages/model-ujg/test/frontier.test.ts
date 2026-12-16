// What a resolution lacks, as the resolvers report it and replay recomputes it: each kind of frontier, what is never a
// frontier, and what replay refuses to take on a resolver's word. Nothing here opens a browser or acquires anything:
// each stage is the representation the binding would supply for the frontier of the stage before.
import assert from "node:assert/strict";
import test from "node:test";

import { frontierOf, fixtureMembers, type ConcreteFrontier, type Frontier, type PathProposal } from "../src/extension.js";
import { loadUjgDocumentGraph } from "../src/imports.js";
import { asKernelView, createKernel } from "../src/planner/kernel.js";
import { replay } from "../src/planner/replay.js";
import type { RepresentationInput } from "../src/representation.js";
import { buildUjgModel } from "../src/versions/ed/build.js";
import { concreteFiles, fileRepresentation, memberOptions } from "./support/concrete.js";
import { model, optionsScope, resolveRename, withFiles, withMenu, withSelection } from "./support/renaming.js";
import { scenarioResolution } from "./support/resolution.js";
import { memberVisitor } from "./support/resolvers.js";

const session = { personaId: "urn:persona", touchpointId: "urn:touchpoint" };
const stages = {
  entering: {} as RepresentationInput,
  arrival: withFiles(),
  selection: withMenu(withFiles()),
  complete: withSelection(withMenu(withFiles()))
};
const edges = (representation: RepresentationInput) => resolveRename(representation).result.moves.map((move) => move.edge);

test("each missing piece of information is one kind of frontier, and the resolution ends there instead of failing", () => {
  const found = Object.entries(stages).map(([stage, representation]) => [stage, resolveRename(representation).proposals[0]!.frontier?.kind]);
  assert.deepEqual(found, [["entering", "entering"], ["arrival", "arrival"], ["selection", "selection"], ["complete", undefined]]);
  const [entering, arrival, selection] = Object.values(stages).map((representation) => resolveRename(representation).proposals[0]!.frontier!);
  assert.deepEqual([entering!.kind === "entering" && [entering.collection, entering.source.vertex, entering.transition, entering.locators]],
    [["urn:collection:files", "urn:s:list", "urn:t:select", ["urn:locator:notes-file"]]]);
  assert.deepEqual([arrival!.kind === "arrival" && [arrival.collection, arrival.entry, arrival.locators, arrival.scope.at(-1)]],
    [["urn:collection:options", "urn:e:options", ["urn:locator:rename"], { journey: "urn:j:options", via: "urn:s:menu" }]]);
  assert.deepEqual([selection!.kind === "selection" && [selection.selector, selection.source.vertex, selection.source.member]], [["urn:selector:rename", "urn:s:option", "Rename"]]);
});

test("each stage goes on from where the stage before it stopped, and the last one takes the whole path", () => {
  const taken = Object.values(stages).map(edges);
  assert.deepEqual(taken.map((moves) => moves.length), [0, 2, 4, 6]);
  for (const [index, moves] of taken.entries()) if (index) assert.deepEqual(moves.slice(0, taken[index - 1]!.length), taken[index - 1], "a resolution over more information begins as the one over less did");
  assert.deepEqual(taken.at(-1), ["urn:t:select", "urn:t:open-options", "urn:t:option-border", "urn:t:option-border", "urn:t:rename", "urn:t:submit"]);
});

test("a frontier is replayed and returned with the semantic history of what came before it, and nothing is checked past it", () => {
  for (const [stage, representation] of Object.entries(stages)) {
    const { proposals, result } = resolveRename(representation);
    assert.deepEqual(result.frontier, proposals[0]!.frontier, stage);
    assert.deepEqual(result.executionProblems, [], stage);
    if (stage === "complete") continue;
    // Its steps are all that was agreed on; no Step has ended, and no checkpoint is owed for an unfinished walk.
    assert.deepEqual(result.evidence.endpoints, ["urn:step:rename: frontier"], stage);
    assert.ok(result.history.length > 0, stage);
    assert.deepEqual(result.history.map((record) => record.instruction), result.instructions.map((item) => item.instruction), stage);
  }
});

test("a stay is observed once its member is identified, and a frontier flushes no checkpoint of the stay it stops at", () => {
  const stays = (representation: RepresentationInput) => resolveRename(representation).result.history.flatMap((record) => record.instruction.kind === "state" ? [`${record.instruction.vertex}${record.instruction.member ? `/${record.instruction.member}` : ""}`] : []);
  assert.deepEqual(stays(stages.arrival), ["urn:s:list", "urn:s:file-item"], "no stay of the menu is observed while it has no member");
  assert.deepEqual(stays(stages.selection), ["urn:s:list", "urn:s:file-item", "urn:s:option/Open", "urn:s:option/Share"], "the stay at Rename waits for the frontier to be resolved");
  assert.deepEqual(stays(stages.complete).slice(-2), ["urn:s:form", "urn:s:option/Rename"]);
});

test("the last stage is the one a full representation resolves to, in one pass", () => {
  const one = resolveRename({ ...stages.complete });
  const again = resolveRename(withSelection(withMenu(withFiles())));
  assert.deepEqual(one.result.moves.map((move) => move.edge), again.result.moves.map((move) => move.edge));
  assert.equal(one.result.frontier, undefined);
  assert.deepEqual(one.result.history.map((record) => record.instruction), again.result.history.map((record) => record.instruction));
  assert.deepEqual(one.proposals[0]!.steps.length, again.proposals[0]!.steps.length);
});

test("a frontier depends only on what was supplied: information for another collection or another member moves it nowhere", () => {
  const unrelated = withFiles(["report", "notes"]);
  const elsewhere = { ...unrelated, recognition: [...unrelated.recognition!, { collection: "urn:collection:options", scope: optionsScope("report"), complete: true, members: [{ key: "Open", matches: {} }] }] };
  assert.deepEqual(resolveRename(elsewhere).proposals[0]!.frontier, resolveRename(unrelated).proposals[0]!.frontier);
});

// What recognition says of a requirement is a different thing in each case, and only the first is a frontier.
const files = buildUjgModel(await loadUjgDocumentGraph(concreteFiles));
const resolveFiles = (representation: RepresentationInput) => scenarioResolution(files, representation, memberOptions);
const recognizing = (change: (members: readonly { key: string; matches: Readonly<Record<string, boolean>> }[]) => unknown, complete = true): RepresentationInput => {
  const supplied = fileRepresentation();
  return { ...supplied, recognition: supplied.recognition!.map((item) => item.collection === "urn:collection:files" ? { ...item, complete, members: change(item.members) as typeof item.members } : item) };
};

test("what recognition says of a requirement decides whether the resolution lacks information or has what it needs", () => {
  const { structure } = fileRepresentation();
  // Not recognized at all: the information is missing, which says nothing of the members.
  const unrecognized = resolveFiles({ structure });
  assert.equal(unrecognized.proposals[0]!.frontier?.kind, "objective");
  assert.equal(unrecognized.result.frontier?.kind, "objective");
  // Recognized: the resolution goes on, and it reaches the member the fixture asks for.
  const recognized = resolveFiles(fileRepresentation());
  assert.equal(recognized.proposals[0]!.frontier, undefined);
  assert.ok(recognized.result.moves.some((move) => move.edge === "urn:t:submit"));
});

test("incomplete recognition, an empty collection, no qualifying member and several are failures that never claim more than was recognized", () => {
  assert.throws(() => resolveFiles(recognizing((members) => members, false)), /Unresolved member requirement urn:collection:files: incomplete recognition establishes neither the absence nor the uniqueness/);
  assert.throws(() => resolveFiles(recognizing(() => [])), /Unresolved member requirement urn:collection:files: no established qualifying member in the current scope; the collection is recognized empty, so the expected fixture member is absent/);
  assert.throws(() => resolveFiles(recognizing((members) => members.map((member) => ({ ...member, matches: {} })))), /no established qualifying member in the current scope; none of 3 recognized members qualifies, so the expected fixture member is absent/);
  assert.throws(() => resolveFiles(recognizing((members) => members.map((member) => ({ ...member, matches: { "urn:fixture:locator:file-b": true } })))), /Ambiguous member requirement urn:collection:files: 3 qualifying members/);
});

test("incomplete recognition with a match still establishes nothing: it is never taken for the one member", () => {
  const incomplete = recognizing((members) => members, false);
  assert.throws(() => resolveFiles(incomplete), /incomplete recognition/);
  assert.equal(resolveFiles(recognizing((members) => members)).proposals[0]!.frontier, undefined);
});

// What replay will not take on a resolver's word. Each claim is recomputed from the steps it comes with.
const claimed = (stage: RepresentationInput, change: (frontier: ConcreteFrontier) => unknown): { run: () => unknown; proposals: readonly PathProposal[] } => {
  const { kernel, authority, resolver, proposals } = resolveRename(stage);
  const frontier = change(proposals[0]!.frontier!) as ConcreteFrontier | undefined;
  const altered = [{ ...proposals[0]!, frontier }] as readonly PathProposal[];
  return { proposals: altered, run: () => replay(model, resolver, altered, kernel, authority) };
};

test("replay refuses a frontier of another kind, another place, or another session than the one the steps end in", () => {
  assert.throws(claimed(stages.arrival, (frontier) => ({ ...frontier, kind: "objective" })).run, /ends at a objective frontier of urn:collection:options.*but arrival information of urn:collection:options.* is missing first/);
  assert.throws(claimed(stages.arrival, (frontier) => ({ ...frontier, entry: "urn:e:other" })).run, /ends at a arrival frontier .* but arrival information .* is missing first/);
  assert.throws(claimed(stages.arrival, (frontier) => ({ ...frontier, locators: [] })).run, /ends at a arrival frontier/);
  assert.throws(claimed(stages.arrival, (frontier) => ({ ...frontier, session: { personaId: "urn:persona", touchpointId: "urn:elsewhere" } })).run, /ends at a arrival frontier in .*urn:elsewhere.*, which was never opened/);
  assert.throws(claimed(stages.selection, (frontier) => ({ ...frontier, selector: "urn:selector:other" })).run, /ends at a selection frontier, but no permitted movement of .* lacks that information/);
  assert.throws(claimed(stages.entering, (frontier) => ({ ...frontier, transition: "urn:t:open-options" })).run, /ends at a entering frontier, but no permitted movement of .* lacks that information/);
});

test("replay refuses a frontier while other information is missing first, and one whose information the steps already have", () => {
  const entering = resolveRename(stages.entering).proposals[0]!.frontier!;
  // The information of the list is known now, and the menu's is not: the resolver cannot ask for the list again.
  assert.throws(claimed(stages.arrival, () => entering).run, /ends at a entering frontier while arrival information of urn:collection:options .* is missing first/);
  const selection = resolveRename(stages.selection).proposals[0]!.frontier!;
  assert.throws(claimed(stages.complete, () => selection).run, /ends at a selection frontier, but no permitted movement of .* lacks that information/);
  // A frontier is no excuse to stop where the resolution could go on: arrival and objective claims must be what replay finds.
  const arrival = resolveRename(stages.arrival).proposals[0]!.frontier!;
  assert.throws(claimed(stages.complete, () => arrival).run, /ends at a arrival frontier of urn:collection:options.*but nothing is missing/);
});

test("only the last proposal of a resolution may end at a frontier", () => {
  const kernel = createKernel(files, { structure: fileRepresentation().structure });
  const resolver = memberVisitor({ entry: "urn:e:app", session });
  const [proposal] = resolver.resolve({ model: files, kernel: asKernelView(kernel), options: { members: memberOptions.members } });
  assert.equal(proposal!.frontier?.kind, "objective");
  assert.doesNotThrow(() => replay(files, resolver, [proposal!], kernel));
  assert.throws(() => replay(files, resolver, [proposal!, { ...proposal!, name: "second" }], kernel), /a frontier ends the resolution, but another proposal follows it/);
});

test("a custom resolver that knows no Scenario ends at a frontier too, and replay recomputes it from its own fixture members", () => {
  const kernel = createKernel(files, { structure: fileRepresentation().structure });
  const resolver = memberVisitor({ entry: "urn:e:app", session });
  const [proposal] = resolver.resolve({ model: files, kernel: asKernelView(kernel), options: { members: memberOptions.members } });
  assert.deepEqual([proposal!.frontier?.kind, proposal!.steps.length], ["objective", 1]);
  const result = replay(files, resolver, [proposal!], kernel);
  assert.deepEqual(result.frontier, proposal!.frontier);
  assert.deepEqual(result.moves, []);
  // The same resolver, with the recognition supplied, continues from there to the member it was asked for.
  const supplied = createKernel(files, fileRepresentation());
  const [continued] = resolver.resolve({ model: files, kernel: asKernelView(supplied), options: { members: memberOptions.members } });
  assert.equal(continued!.frontier, undefined);
  assert.ok(continued!.steps.length > proposal!.steps.length);
  assert.deepEqual(continued!.steps.slice(0, proposal!.steps.length), proposal!.steps);
});

test("an arrival is asked for before an objective, whichever the resolution reaches first: every stay inside depends on it", () => {
  // The files are listed but nothing is recognized in them, and the menu of the one that opens is not identified either.
  const kernel = createKernel(model, { structure: withFiles().structure });
  const requirements = fixtureMembers(model, "frontier test", { "urn:collection:files": "urn:locator:notes-file" });
  let configuration = kernel.open({ entry: "urn:e:app" });
  const lacking = (): Frontier | undefined => frontierOf(model, asKernelView(kernel), configuration, requirements);
  assert.equal(lacking(), undefined, "an entry that exposes no collection asks for nothing yet");
  for (const [edge, member, asked] of [["urn:t:select", "notes", "objective"], ["urn:t:open-options", undefined, "arrival"]] as const) {
    const next = kernel.permittedMoves(configuration).find((candidate) => candidate.edge === edge && candidate.targetMember?.key === member);
    assert.ok(next, edge);
    configuration = kernel.apply(configuration, next);
    if (asked === "objective") assert.equal(lacking()?.kind, "objective", "the files are listed and nothing was recognized in them");
  }
  const first = lacking();
  assert.deepEqual([first?.kind, first?.kind === "arrival" && first.collection], ["arrival", "urn:collection:options"]);
});

test("an arrival belongs to its own scope: the same entry under another file, with the same member keys, is not identified by it", () => {
  const kernel = createKernel(model, withMenu(withFiles(), "notes"));
  const requirements = fixtureMembers(model, "frontier test", { "urn:collection:files": "urn:locator:notes-file" });
  const opened = (file: string) => {
    let configuration = kernel.open({ entry: "urn:e:app" });
    for (const edge of ["urn:t:select", "urn:t:open-options"]) {
      const next = kernel.permittedMoves(configuration).find((candidate) => candidate.edge === edge && (edge !== "urn:t:select" || candidate.targetMember?.key === file));
      assert.ok(next, `${edge} for ${file}`);
      configuration = kernel.apply(configuration, next);
    }
    return frontierOf(model, asKernelView(kernel), configuration, requirements);
  };
  assert.equal(opened("notes"), undefined, "the menu of notes was identified by its arrival");
  const report = opened("report");
  assert.deepEqual([report?.kind, report?.kind === "arrival" && report.scope.map(({ member }) => member?.key)], ["arrival", [undefined, "report", undefined, undefined]]);
  assert.deepEqual(report?.kind === "arrival" && report.scope, optionsScope("report"));
});
