// What decides whether the Rename option's InvokingTransition is taken, and where it enters: its guard, judged at the
// exact member it is offered at, and the entry its EntrySelector selects, which only a supplied selection establishes.
// Nothing here opens a browser; each representation is what the binding would have supplied.
import assert from "node:assert/strict";
import test from "node:test";

import { replay } from "../src/planner/replay.js";
import type { RepresentationInput } from "../src/representation.js";
import { model, resolveRename, withFiles, withMenu, withSelection } from "./support/renaming.js";

const menu = withMenu(withFiles());
const selected = withSelection(menu);
/** `representation` with the recognition of the options `change`d. */
const recognizingOptions = (representation: RepresentationInput, change: (members: readonly { key: string; matches: Readonly<Record<string, boolean>> }[], complete: boolean) => { members: unknown; complete: boolean }): RepresentationInput => ({
  ...representation,
  recognition: representation.recognition!.map((item) => item.collection === "urn:collection:options" ? { ...item, ...change(item.members, item.complete ?? false) } as typeof item : item)
});
const without = (representation: RepresentationInput) => ({ ...representation, recognition: representation.recognition!.filter((item) => item.collection !== "urn:collection:options") });
const taken = (representation: RepresentationInput) => resolveRename(representation).result.instructions.flatMap(({ instruction }) => instruction.kind === "transition" ? [`${instruction.transition}${instruction.from.member ? ` at ${instruction.from.member}` : ""}${instruction.selectedEntry ? ` into ${instruction.selectedEntry}` : ""}`] : []);

test("a guard is judged at the member the transition is offered at: false where it is not Rename, true where it is", () => {
  const { result } = resolveRename(selected);
  assert.ok(taken(selected).includes("urn:t:rename at Rename into urn:e:rename-a"));
  const excluded = [result.evidence.conditionExcluded ?? []].flat().filter((line) => line.includes("urn:t:rename at"));
  assert.ok(excluded.length > 0, "the other options offer it too, and their guard is false");
  assert.ok(excluded.every((line) => /urn:t:rename at urn:j:options \(o\d+\) excluded: guard urn:condition:rename recognized as false$/.test(line)), excluded.join("\n"));
  assert.deepEqual(result.executionProblems, []);
});

test("a guard whose recognition is not there yet is a frontier on the options, and is neither true nor false", () => {
  const { proposals, result } = resolveRename(without(menu));
  const frontier = proposals[0]!.frontier!;
  assert.deepEqual([frontier.kind, frontier.kind === "objective" && frontier.collection, frontier.kind === "objective" && frontier.locators], ["objective", "urn:collection:options", ["urn:locator:rename"]]);
  assert.deepEqual(result.moves.map((move) => move.edge), ["urn:t:select", "urn:t:open-options"], "it is asked for where the stay is: no member was moved to for it");
  assert.equal(result.evidence.conditionExcluded, undefined, "nothing was excluded for a guard nobody could judge");
});

test("a guard that incomplete recognition cannot judge, or that nothing qualifies for, fails closed and says which", () => {
  const incomplete = recognizingOptions(selected, (members) => ({ members, complete: false }));
  assert.throws(() => resolveRename(incomplete), /Unresolved member requirement urn:condition:rename: incomplete recognition establishes neither the absence nor the uniqueness of a qualifying member/);
  const lacking = recognizingOptions(selected, (members) => ({ members: members.filter((member) => member.key !== "Rename"), complete: true }));
  assert.throws(() => resolveRename(lacking), /Unresolved member requirement urn:condition:rename: no established qualifying member in the current scope; none of 3 recognized members qualifies$/);
  const nothing = recognizingOptions(selected, () => ({ members: [], complete: true }));
  assert.throws(() => resolveRename(nothing), /no established qualifying member in the current scope; the collection is recognized empty$/);
  const several = recognizingOptions(selected, (members) => ({ members: members.map((member) => ({ ...member, matches: { "urn:locator:rename": true } })), complete: true }));
  assert.throws(() => resolveRename(several), /Ambiguous member requirement urn:condition:rename: 4 qualifying members/);
});

test("an entry is selected only by a supplied selection: without one the movement is a frontier, never a guess at the first entry", () => {
  const unselected = resolveRename(menu);
  assert.equal(unselected.proposals[0]!.frontier?.kind, "selection");
  assert.deepEqual(taken(menu).slice(-2), ["urn:t:option-border at Open", "urn:t:option-border at Share"], "the movement waits, and nothing else is taken instead");
  assert.equal(taken(menu).some((move) => move.startsWith("urn:t:rename")), false);
  assert.equal(unselected.proposals[0]!.frontier?.kind === "selection" && unselected.proposals[0]!.frontier.selector, "urn:selector:rename");
});

test("a supplied selection chooses the entry the Graph enters, whichever it is", () => {
  const into = (entry: string) => taken(withSelection(menu, "notes", entry)).filter((move) => move.startsWith("urn:t:rename"));
  assert.deepEqual(into("urn:e:rename-a"), ["urn:t:rename at Rename into urn:e:rename-a"]);
  assert.deepEqual(into("urn:e:rename-b"), ["urn:t:rename at Rename into urn:e:rename-b"]);
  for (const entry of ["urn:e:rename-a", "urn:e:rename-b"]) assert.equal(resolveRename(withSelection(menu, "notes", entry)).result.frontier, undefined, entry);
});

test("a selection of no entry, or of several, is supplied information that decides nothing: it fails, and is no frontier", () => {
  const supplied = (entries: readonly string[]) => ({ ...selected, structure: { ...selected.structure, selections: [{ ...selected.structure!.selections![0]!, entries }] } });
  assert.throws(() => resolveRename(supplied([])), /Blocked at urn:j:options \(o\d+\): urn:t:rename: EntrySelector urn:selector:rename resolved no entry/);
  assert.throws(() => resolveRename(supplied(["urn:e:rename-a", "urn:e:rename-b"])), /Unresolved branch at urn:j:options \(o\d+\): urn:t:rename, urn:t:rename; a custom resolver can choose/);
});

test("replay never takes the first entry of an unselected EntrySelector for the one the selection selects", () => {
  const { proposals } = resolveRename(selected);
  const step = proposals[0]!.steps.find((item) => "move" in item && item.move.edge === "urn:t:rename");
  assert.ok(step && "move" in step);
  assert.equal(step.move.toEntry, "urn:e:rename-a");
  // The same steps over what was supplied before the selection: the Graph can perform the movement, and nothing executes it.
  const unselected = resolveRename(menu);
  const replayed = replay(model, unselected.resolver, proposals, unselected.kernel, unselected.authority);
  assert.deepEqual(replayed.executionProblems, [`Blocked at urn:j:options (o9): urn:t:rename: EntrySelector destination urn:e:rename-a is structurally possible but unresolved`]);
  assert.deepEqual(resolveRename(selected).result.executionProblems, []);
});

test("a member the arrival identified that recognition does not know is a disagreement reported, and the structure it was told stays", () => {
  const withoutOpen = recognizingOptions(selected, (members) => ({ members: members.filter((member) => member.key !== "Open"), complete: true }));
  const { kernel, result } = resolveRename(withoutOpen);
  assert.equal(kernel.representation.disagreements.length, 1);
  assert.match(kernel.representation.disagreements[0]!, /^Expected member Open of urn:collection:options is absent from completely recognized structure in /);
  assert.equal(result.frontier, undefined, "a disagreement is reported with the path, not instead of it");
  assert.ok(taken(withoutOpen).includes("urn:t:rename at Rename into urn:e:rename-a"));
});
