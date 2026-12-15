// What a page's answer makes of the representation a resolution goes on with, and how that lowers: the members a
// frontier asks for, the structure they give rise to and what is never rewritten, and the observations that are made
// inside the members around them. A scripted page answers, so that nothing here knows a browser.
import assert from "node:assert/strict";
import test from "node:test";

import type { ResolvedAccessibleLocator, ResolvedObservationBinding } from "@journey-mesh/execution-model";
import type { RecognizedMembers } from "@journey-mesh/plugin";
import { loadUjgDocumentGraph } from "../src/imports.js";
import { resolveEdJourneyPath } from "../src/compile.js";
import type { RepresentationInput } from "../src/representation.js";
import { acquire, compiler, files, filesMenu, options, page, request, scenario } from "./support/files-page.js";

const stages = await acquire();
const [entering, arrival, complete] = stages;
/** What the last resolution was made with: everything the page showed. */
const finalRepresentation = complete!.representation as RepresentationInput;

test("each frontier asks for the members of one collection, and what it is answered lets the path go on from there", () => {
  assert.deepEqual(stages.map(({ path }) => path.frontier && [path.frontier.recognition.collection, (path.frontier.identity as { kind: string }).kind, path.frontier.recognition.arrival]),
    [["urn:collection:files", "entering", false], ["urn:collection:options", "arrival", true], undefined]);
  assert.deepEqual(stages.map(({ path }) => path.steps.length), [1, 4, 13]);
  const [files, options] = [entering!.path.frontier!.recognition, arrival!.path.frontier!.recognition];
  assert.deepEqual([files.members.map(({ id }) => id), files.qualifiers.map(({ id }) => id)], [["urn:binding:row"], ["urn:locator:notes-file"]]);
  assert.deepEqual([options.members.map(({ id }) => id), options.qualifiers.map(({ id }) => id)], [["urn:binding:option"], ["urn:locator:rename"]]);
});

test("a path that continues another begins with every step of it exactly as it was, and what waited for its member comes after", () => {
  for (const [before, after] of [[entering, arrival], [arrival, complete]] as const) {
    assert.deepEqual(after!.path.steps.slice(0, before!.path.steps.length), before!.path.steps);
  }
  const deferred = complete!.path.steps[arrival!.path.steps.length]!;
  assert.deepEqual([deferred.kind, deferred.kind === "state" && deferred.state.id], ["state", "urn:s:option"]);
  assert.equal(arrival!.path.steps.at(-1)!.id.endsWith("open-options"), true);
});

test("the page the user is on when a path stops is the last thing the path did there, whether or not it has been performed", () => {
  const [first, second] = [entering!.path.frontier!.target, arrival!.path.frontier!.target];
  assert.deepEqual([first.id, second.id], [entering!.path.steps.at(-1)!.id, arrival!.path.steps.at(-1)!.id]);
  assert.deepEqual([first.entry.id, second.entry.id], ["urn:e:files", "urn:e:file"]);
});

const describe = (locator: ResolvedAccessibleLocator): string => `${locator.role ?? "custom"}${locator.accessibleName ? ` ${locator.accessibleName}` : ""}${locator.contexts.length ? ` in ${locator.contexts.map(describe).join(" > ")}` : ""}`;
const located = (bindings: readonly ResolvedObservationBinding[] = []) => bindings.flatMap(({ locators }) => locators.map(describe));
const lowered = Object.fromEntries(complete!.path.steps.map((step) => [step.id.split(":").slice(-1)[0], step]));

test("an observation is made inside the members around it, and at the member it is at, and never by what invoked it", () => {
  const notes = "custom";
  const state = (name: string) => lowered[name] && "target" in lowered[name]! ? located(lowered[name].target.bindings) : [];
  const command = (name: string) => lowered[name] && "observation" in lowered[name]! ? located((lowered[name] as { observation?: { bindings: readonly ResolvedObservationBinding[] } }).observation?.bindings) : [];
  // The Command of a movement into a collection is on the member it enters, which nothing encloses.
  assert.deepEqual(command("select"), ["listitem", notes]);
  assert.deepEqual(command("open-options"), [`button File actions in ${notes}`]);
  assert.deepEqual(command("rename"), [`menuitem in ${notes}`, `menuitem Rename in ${notes}`]);
  assert.deepEqual(state("file-item"), [`button File actions in ${notes}`]);
  // A dialog that was invoked lies where the page puts it, and not inside the file whose option invoked it.
  assert.deepEqual([state("form"), command("submit")], [["dialog Rename file"], ["button Save"]]);
});

test("a member recognized without a locator cannot be observed in or at, and is refused rather than guessed", async () => {
  const { materialisation } = await compiler();
  const unlocated = { ...finalRepresentation, recognition: finalRepresentation.recognition!.map((item) => ({ ...item, members: item.members.map(({ locator: _locator, ...member }) => member) })) };
  await assert.rejects(materialisation!.resolvePath(filesMenu, scenario, { ...request, representation: unlocated }), /was recognized with no locator, so nothing can be observed in it or at it/);
});

test("what the resolution did is recorded with the plan, so that a plan compiled from the same page does the same", async () => {
  const graph = await loadUjgDocumentGraph(filesMenu);
  const resolved = (representation?: RepresentationInput) => resolveEdJourneyPath(graph, { journeyId: scenario, resolver: request.resolver!, ...(representation ? { representation } : {}) });
  const [first, again, other] = [resolved(finalRepresentation), resolved(finalRepresentation), resolved({ ...finalRepresentation, recognition: finalRepresentation.recognition!.map((item) => item.collection === "urn:collection:files" ? { ...item, members: [...item.members].reverse() } : item) })];
  assert.equal(typeof first.source?.references?.resolution, "string");
  assert.equal(first.source?.references?.resolution, again.source?.references?.resolution);
  assert.equal(resolved().source?.references?.resolution, undefined, "a path resolved without what a page showed has nothing to compare");
  assert.ok(other.frontier === undefined && other.source?.references?.resolution !== undefined);
});

// What integrating adds, and what it will not.
const integrate = async (index: 0 | 1, recognized: RecognizedMembers, representation?: unknown) => {
  const { materialisation } = await compiler();
  return materialisation!.integrate(filesMenu, stages[index]!.path.frontier!, recognized, representation);
};
const structureOf = (integrated: { representation: unknown }) => (integrated.representation as RepresentationInput).structure!;

test("the structure a recognition gives rise to is the movement it enters, or the arrival a user is meant to have, and the order the page shows", async () => {
  const [enteringFiles, arrivingAtMenu] = [structureOf(await integrate(0, files())), structureOf(await integrate(1, options()))];
  assert.deepEqual(enteringFiles.movements!.map(({ transition, destinations }) => [transition, destinations.map(({ key }) => key)]), [["urn:t:select", ["report", "urn:locator:notes-file"]]]);
  assert.deepEqual(arrivingAtMenu.arrivals!.map(({ entry, members }) => [entry, members.map(({ key }) => key)]), [["urn:e:options", ["Open"]]]);
  // The members of a collection that declares one AdjacentTransition are in the order the page shows them, with known ends.
  assert.deepEqual(arrivingAtMenu.movements!.filter(({ direction }) => direction === "forward").map(({ source, destinations }) => [source.member, destinations.map(({ key }) => key)]),
    [["Open", ["Share"]], ["Share", ["Rename"]], ["Rename", ["Delete"]], ["Delete", []]]);
  assert.deepEqual(arrivingAtMenu.movements!.filter(({ direction }) => direction === "backward").map(({ source, destinations }) => [source.member, destinations.length]), [["Open", 0], ["Share", 1], ["Rename", 1], ["Delete", 1]]);
});

test("members that may not be all there is give no order: where nothing says the ends, none is claimed", async () => {
  const incomplete = await integrate(1, { ...options(), complete: false });
  assert.equal(structureOf(incomplete).movements, undefined);
  const { materialisation } = await compiler();
  await assert.rejects(materialisation!.resolvePath(filesMenu, scenario, { ...request, representation: (await (async () => {
    const withFiles = await integrate(0, files());
    return (await materialisation!.integrate(filesMenu, arrival!.path.frontier!, { ...options(), complete: false }, withFiles.representation)).representation;
  })()) }), /incomplete recognition establishes neither the absence nor the uniqueness/);
});

test("a member is named by the locator the model declares for it, or by its accessible name, and members that cannot be told apart are refused", async () => {
  await assert.rejects(integrate(1, options(["Open", "Open"])), /cannot be told apart/);
  await assert.rejects(integrate(1, { members: [{ locator: { role: "menuitem", features: {} }, matches: {} }], complete: true, arrival: { intended: 0 } }), /cannot be told apart/);
  const { arrival: _arrival, ...unsaid } = options();
  await assert.rejects(integrate(1, unsaid), /Nothing says which member of urn:collection:options/);
  await assert.rejects(integrate(1, options(["Open", "Share"], { intended: 2 })), /Nothing says which member of urn:collection:options/);
});

test("where a user is meant to arrive and where focus is are two things, and neither is made of the other", async () => {
  const [agreed, elsewhere, nowhere] = await Promise.all([options(), options(undefined, { intended: 0, focused: 2 }), options(undefined, { intended: 0 })].map((recognized) => integrate(1, recognized)));
  assert.equal(agreed.mismatch, undefined);
  assert.equal(elsewhere.mismatch, "focus is at Rename, but a user is meant to arrive at Open");
  assert.equal(nowhere.mismatch, "no member holds focus, but a user is meant to arrive at Open");
  for (const integrated of [agreed, elsewhere, nowhere]) assert.deepEqual(structureOf(integrated).arrivals!.map(({ members }) => members.map(({ key }) => key)), [["Open"]]);
});

test("what was recognized is kept as it was found: recognizing again is the same or is refused, and what disagrees with an expectation is never taken over it", async () => {
  const first = await integrate(0, files());
  assert.deepEqual((await integrate(0, files(), first.representation)).representation, first.representation);
  await assert.rejects(integrate(0, files(["report", "notes", "todo"]), first.representation), /was recognized before, and is not the same now/);
  const { structure } = finalRepresentation;
  const expected = { structure: { ...structure, members: [{ collection: "urn:collection:files", scope: structure!.movements![0]!.source.scope, key: "gone" }] } };
  await assert.rejects(integrate(0, files(), expected), /disagrees with what was expected: Expected member gone of urn:collection:files is absent from completely recognized structure/);
  assert.deepEqual(expected.structure.members.map(({ key }) => key), ["gone"], "the expectation is not edited");
});

test("a selection is not something a page shows: no recognition answers it", async () => {
  const { materialisation } = await compiler();
  const frontier = { ...stages[0]!.path.frontier!, identity: { kind: "selection", selector: "urn:selector", source: { scope: [], vertex: "urn:s:option" }, session: {} } };
  await assert.rejects(materialisation!.integrate(filesMenu, frontier, files(), undefined), /Nothing a page shows says which entry urn:selector selects at urn:s:option/);
});
