// What a resolution did, as the next one has to continue it. A continuation is a resolution over more information that
// does the same first and goes further: nothing but the history of the one before it is carried over. Nothing here
// opens a browser; each representation is what the binding would have supplied for the frontier before it.
import assert from "node:assert/strict";
import test from "node:test";

import { compileEdJourneyPlan, resolveEdJourneyPath } from "../src/compile.js";
import { loadUjgDocumentGraph } from "../src/imports.js";
import type { Instruction } from "../src/instruction.js";
import type { ScopePart } from "../src/graph/position.js";
import { noContinuation, type HistoryRecord, type Resolved } from "../src/planner/history.js";
import type { RepresentationInput } from "../src/representation.js";
import { buildUjgModel } from "../src/versions/ed/build.js";
import { concreteFiles, fileRepresentation, memberOptions } from "./support/concrete.js";
import { resolveRename, withFiles, withMenu, withSelection } from "./support/renaming.js";
import { scenarioResolution } from "./support/resolution.js";

const stages: readonly RepresentationInput[] = [{}, withFiles(), withMenu(withFiles()), withSelection(withMenu(withFiles()))];
const resolved = (representation: RepresentationInput): Resolved => {
  const { result } = resolveRename(representation);
  return { history: result.history, ...(result.frontier ? { frontier: result.frontier } : {}) };
};
const [entering, arrival, selection, complete] = stages.map(resolved) as [Resolved, Resolved, Resolved, Resolved];
const moves = (item: Resolved) => item.history.flatMap(({ instruction }) => instruction.kind === "transition" ? [instruction.transition] : []);

test("a resolution over more information continues the one over less, at every stage and from any earlier one", () => {
  const all = [entering, arrival, selection, complete];
  for (const [index, previous] of all.entries()) for (const next of all.slice(index + 1)) assert.equal(noContinuation(previous, next), undefined, `${moves(previous).length} moves, then ${moves(next).length}`);
  assert.deepEqual([entering, arrival, selection, complete].map((item) => moves(item).length), [0, 2, 4, 6]);
});

test("every record keeps the lifecycle of its movement: what it entered, retained and removed, and the invocation it returned from", () => {
  const records = complete.history.filter((record) => record.lifecycle);
  assert.deepEqual(records.map((record) => (record.instruction as Extract<Instruction, { kind: "transition" }>).transition),
    ["urn:t:select", "urn:t:open-options", "urn:t:option-border", "urn:t:option-border", "urn:t:rename", "urn:t:submit"]);
  assert.ok(records.every((record) => record.lifecycle!.entered.length + record.lifecycle!.retained.length > 0));
  const returned = records.filter((record) => record.lifecycle!.invocationReturn);
  assert.deepEqual(returned.map((record) => (record.instruction as Extract<Instruction, { kind: "transition" }>).transition), ["urn:t:submit"]);
  // The invocation's source is suspended, and what the invoked Journey took with it goes when it returns.
  assert.ok(returned[0]!.lifecycle!.removed.length > 0);
  assert.ok(records.find((record) => (record.instruction as { transition?: string }).transition === "urn:t:rename")!.lifecycle!.retained.length > 0);
  for (const record of complete.history.filter((item) => item.observed)) assert.ok(record.observed!.checkpoint >= 0);
});

test("a prefix is the same movement, in the same session, at the same occurrence: any other is a divergence at its own instruction", () => {
  const previous = selection;
  const changed = (index: number, change: (record: HistoryRecord) => HistoryRecord): Resolved => ({ history: complete.history.map((record, at) => at === index ? change(record) : record) });
  const first = previous.history.findIndex((record) => record.instruction.kind === "transition");
  const last = previous.history.map(({ instruction }) => instruction.kind).lastIndexOf("transition");
  assert.match(noContinuation(previous, changed(first, (record) => ({ ...record, occurrence: "o999" })))!, new RegExp(`^Resolution history diverged at instruction ${first + 1}, urn:t:select$`));
  assert.match(noContinuation(previous, changed(last, (record) => ({ ...record, session: "urn:other urn:touchpoint" })))!, new RegExp(`^Resolution history diverged at instruction ${last + 1}, urn:t:option-border$`));
  assert.match(noContinuation(previous, changed(last, (record) => ({ ...record, lifecycle: { ...record.lifecycle!, removed: [...record.lifecycle!.removed, "o999"] } })))!, /^Resolution history diverged at instruction \d+, urn:t:option-border$/);
  assert.match(noContinuation(previous, changed(1, (record) => ({ ...record, instruction: { ...record.instruction, transition: "urn:t:cancel" } as Instruction })))!, /^Resolution history diverged at instruction 2, urn:t:select$/);
  const state = previous.history.findIndex((record) => record.observed);
  assert.match(noContinuation(previous, changed(state, (record) => ({ ...record, observed: { ...record.observed!, checkpoint: 99 } })))!, new RegExp(`^Resolution history diverged at instruction ${state + 1}, urn:s:list$`));
});

test("a continuation that does less, or does something else first, is no continuation", () => {
  assert.match(noContinuation(arrival, entering)!, /^Resolution history diverged at instruction 2, urn:t:select$/);
  assert.match(noContinuation(complete, selection)!, /^Resolution history diverged at instruction \d+, urn:s:option$/);
  const reordered: Resolved = { history: [complete.history[1]!, complete.history[0]!, ...complete.history.slice(2)] };
  assert.match(noContinuation(arrival, reordered)!, /^Resolution history diverged at instruction 1, urn:s:list$/);
});

test("a stay may gain the member its arrival identified, and nothing else of it may change", () => {
  const borders = complete.history.filter((record) => record.instruction.kind === "transition" && record.instruction.transition === "urn:t:option-border");
  const [{ instruction }] = borders;
  assert.ok(instruction!.kind === "transition" && instruction!.from.member === "Open");
  const at = complete.history.indexOf(borders[0]!);
  /** The history with the stays that its records leave changed, as it was when it stopped at the arrival at the options. */
  const stopped = (instead: (from: Extract<Instruction, { kind: "transition" }>["from"]) => unknown, only = [at]): Resolved => ({
    history: complete.history.map((record, index) => only.includes(index) && record.instruction.kind === "transition" ? { ...record, instruction: { ...record.instruction, from: instead(record.instruction.from) } as Instruction } : record),
    frontier: arrival.frontier!
  });
  const unidentified = stopped(({ member: _member, ...stay }) => stay);
  assert.equal(arrival.frontier?.kind, "arrival");
  assert.equal(noContinuation(unidentified, complete), undefined, "a stay entered without its member may be continued with it");
  assert.equal(noContinuation(stopped(({ member: _member, ...stay }) => ({ ...stay, member: undefined })), complete), undefined, "a member that was never stated is no member");
  assert.match(noContinuation(complete, unidentified)!, /^Resolution history diverged at instruction \d+, urn:t:option-border$/, "a stay that had its member cannot lose it");
  assert.match(noContinuation(complete, stopped((from) => ({ ...from, member: "Share" })))!, /diverged/, "nor take another");
  assert.match(noContinuation(unidentified, stopped(({ member: _member, ...stay }) => ({ ...stay, vertex: "urn:s:other" })))!, /diverged/, "no other part of the stay may differ");
  assert.match(noContinuation(unidentified, stopped((from) => ({ ...from, scope: [...from.scope].reverse() })))!, /diverged/, "not even in the order of its scope");
  // Only the arrival at which a resolution stopped gives a stay its member: not a resolution that stopped anywhere else, nor one that stopped at another stay.
  assert.match(noContinuation({ history: unidentified.history, frontier: entering.frontier! }, complete)!, /diverged/, "a resolution that stopped at another gap");
  assert.match(noContinuation({ history: unidentified.history }, complete)!, /diverged/, "or at none");
  assert.match(noContinuation({ history: unidentified.history, frontier: { ...arrival.frontier!, vertex: "urn:s:other" } as Resolved["frontier"] }, complete)!, /diverged/, "or at another vertex");
  // One arrival gives one member.
  const both = borders.map((record) => complete.history.indexOf(record));
  assert.equal(both.length, 2);
  assert.match(noContinuation(stopped(({ member: _member, ...stay }) => stay, both), complete)!, /^Resolution history gained more than one member where the arrival at urn:collection:options .* establishes one: Open, Share$/);
});

test("a resolution that ends where the one before it ended has gone nowhere, and any other end is progress", () => {
  const stalled = noContinuation(entering, resolved(stages[0]!));
  assert.equal(stalled, "No progress at urn:collection:files in urn:j:app / urn:j:files");
  assert.equal(noContinuation(entering, arrival), undefined);
  assert.equal(noContinuation(arrival, complete), undefined, "a complete path is progress, whatever the one before it asked for");
  assert.equal(noContinuation(selection, resolved(withMenu(withFiles()))), "No progress at the entry urn:selector:rename selects at urn:s:option in urn:j:app / urn:j:files(notes) / urn:j:file / urn:j:options");
  // The same question about another place is a different question.
  const elsewhere: Resolved = { history: entering.history, frontier: { ...entering.frontier!, ...(entering.frontier!.kind === "entering" ? { transition: "urn:t:other" } : {}) } };
  assert.equal(noContinuation(entering, elsewhere), undefined);
  assert.equal(noContinuation({ history: [] }, { history: [] }), undefined, "nothing was asked for, so nothing is stuck");
});

// A stay at a collection is observed when the application opens, before it has a member: the checkpoint is history, and
// the member it gains with the arrival is the one change a continuation may make of it.
const files = buildUjgModel(await loadUjgDocumentGraph(concreteFiles));
const filesResolved = (representation: RepresentationInput): Resolved => {
  const { result } = scenarioResolution(files, representation, memberOptions);
  return { history: result.history, ...(result.frontier ? { frontier: result.frontier } : {}) };
};
const [fileA] = fileRepresentation().structure!.arrivals!;
/** What the page said of the arrival at the files, and nothing of the options that lie inside the file it arrives at. */
const arrivedAtFile = { structure: { ...fileRepresentation().structure, arrivals: [fileA!] } };
const opened = filesResolved({});
const atFile = filesResolved(arrivedAtFile);
const identified = filesResolved({ structure: fileRepresentation().structure });

test("what was observed before its member was known is continued by the same stay with the member the arrival identified, and one arrival at a time", () => {
  assert.deepEqual([opened.frontier?.kind, atFile.frontier?.kind, identified.frontier?.kind], ["arrival", "arrival", "objective"]);
  const stay = (item: Resolved) => item.history.map(({ instruction }) => instruction.kind === "state" ? { vertex: instruction.vertex, member: instruction.member, scope: instruction.scope.map(({ member }) => member?.key) } : undefined);
  assert.deepEqual(stay(opened), [{ vertex: "urn:s:option", member: undefined, scope: [undefined, undefined, undefined] }]);
  assert.deepEqual(stay(atFile), [{ vertex: "urn:s:option", member: undefined, scope: [undefined, "a", undefined] }], "what lies inside the stay that arrived has the member in its scope, and waits for its own");
  assert.deepEqual(stay(identified), [{ vertex: "urn:s:option", member: "delete", scope: [undefined, "a", undefined] }]);
  assert.equal(noContinuation(opened, atFile), undefined);
  assert.equal(noContinuation(atFile, identified), undefined);
  assert.match(noContinuation(identified, opened)!, /^Resolution history diverged at instruction 1, urn:s:option$/, "and never the other way");
  assert.match(noContinuation(atFile, opened)!, /^Resolution history diverged at instruction 1, urn:s:option$/);
  assert.match(noContinuation(opened, identified)!, /^Resolution history diverged at instruction 1, urn:s:option$/, "an arrival that the resolution did not stop at is not one it may gain");
});

test("the member that a scope gains is the arrival's, in the part that is the arrival's own, and in no other", () => {
  const scoped = (change: (scope: readonly ScopePart[]) => readonly ScopePart[]): Resolved => ({
    history: atFile.history.map((record) => record.instruction.kind === "state" ? { ...record, instruction: { ...record.instruction, scope: change(record.instruction.scope) } } : record),
    ...(atFile.frontier ? { frontier: atFile.frontier } : {})
  });
  const at = (index: number, member: ScopePart["member"]) => (scope: readonly ScopePart[]) => scope.map((part, position) => position === index ? { ...part, member } : part);
  assert.equal(noContinuation(opened, scoped(at(1, { collection: "urn:collection:files", key: "a" }))), undefined);
  for (const [name, change] of Object.entries({
    "in an outer part": at(0, { collection: "urn:collection:files", key: "a" }),
    "in an inner part": at(2, { collection: "urn:collection:files", key: "a" }),
    "of another collection": at(1, { collection: "urn:collection:options", key: "a" }),
    "with more than its address": at(1, { collection: "urn:collection:files", key: "a", extra: true } as never)
  })) assert.match(noContinuation(opened, scoped(change))!, /diverged/, name);
});

// The compile-level entry point: the same continuation, as a binding drives it between two acquisitions.
const graph = await loadUjgDocumentGraph(concreteFiles);
const asked = { resolver: { use: "scenario", options: memberOptions } };

test("resolving a path returns where it stopped, and compiling a plan refuses to stop anywhere", () => {
  const path = resolveEdJourneyPath(graph, { ...asked, representation: {} });
  assert.deepEqual([path.frontier?.kind, path.frontier?.kind === "arrival" && path.frontier.collection], ["arrival", "urn:collection:files"]);
  assert.deepEqual([path.steps.length, path.history.length], [0, 1], "what waits for its member is not executed, and is still what happened");
  assert.throws(() => compileEdJourneyPlan(graph, { ...asked, representation: {} }), /^.*The path needs concrete information from the application at urn:collection:files in urn:j:app \/ urn:j:files$/);
});

test("a path continues the one before it, or it is refused before anything is lowered", () => {
  const previous = resolveEdJourneyPath(graph, { ...asked, representation: {} });
  assert.throws(() => resolveEdJourneyPath(graph, { ...asked, representation: {}, previous }), /^.*No progress at urn:collection:files in urn:j:app \/ urn:j:files$/);
  const forged = { history: complete.history, frontier: previous.frontier };
  assert.throws(() => resolveEdJourneyPath(graph, { ...asked, representation: {}, previous: forged }), /^.*Resolution history diverged at instruction 1, urn:s:list$/);
  // Told where the members are, it is no longer stalled: it goes on to the next arrival, and from there as far as lowering can follow it, and this document has no Surface.
  const next = resolveEdJourneyPath(graph, { ...asked, representation: arrivedAtFile, previous });
  assert.deepEqual([next.frontier?.kind, next.frontier?.kind === "arrival" && next.frontier.collection], ["arrival", "urn:collection:options"]);
  assert.throws(() => resolveEdJourneyPath(graph, { ...asked, representation: { structure: fileRepresentation().structure }, previous: next }), /Expected one Surface for urn:s:/);
});
