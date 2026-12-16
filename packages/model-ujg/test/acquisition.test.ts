// What a page's answer gives a resolution to go on with, and how that lowers: the members a frontier asks for, the
// structure they give rise to, and the observations that are made inside the members around them. A recorded path is
// resolved again from the answers alone. A scripted page answers, so that nothing here knows a browser.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { ResolvedAccessibleLocator, ResolvedObservationBinding } from "@journey-mesh/execution-model";
import type { PathFrontier, RecognizedMembers, RecognizedSelection } from "@journey-mesh/plugin";
import { acquiredInput, type ReadingOrder } from "../src/acquisition.js";
import { loadUjgDocumentGraph } from "../src/imports.js";
import { acquireEdJourneyPath, resolveEdJourneyPath, type Acquisition } from "../src/compile.js";
import type { ConcreteFrontier } from "../src/planner/resolver.js";
import { combinedInput } from "../src/representation.js";
import { buildUjgModel } from "../src/versions/ed/build.js";
import { acquire, askedOf, compiler, exact, files, filesMenu, options, page, request, scenario } from "./support/files-page.js";
import { resolvePanel } from "./support/panels.js";

const stages = await acquire();
const [entering, arrival, , , selecting, complete] = stages;
/** What the page showed at each request of the last resolution, in order. */
const acquired = complete!.path.acquired as readonly Acquisition[];
/** The members a frontier asks for, which only one that is not about a selection does. */
const recognitionOf = (frontier: PathFrontier) => { if (!("recognition" in frontier)) throw new Error("the frontier asks for a selection"); return frontier.recognition; };

test("each frontier asks for the members of one collection or the entry of one selector, and what it is answered lets the path go on from there", () => {
  // What was read serves one movement: the options are read again after each hop along them, and to judge the guard.
  assert.deepEqual(stages.map(({ path }) => path.frontier && [askedOf(path.frontier), (path.frontier.identity as { kind: string }).kind, "recognition" in path.frontier && path.frontier.recognition.arrival]),
    [["urn:collection:files", "entering", false], ["urn:collection:options", "arrival", true], ["urn:collection:options", "objective", false], ["urn:collection:options", "objective", false], ["urn:selector:rename", "selection", false], undefined]);
  assert.deepEqual(stages.map(({ path }) => path.steps.length), [1, 4, 6, 8, 8, 13]);
  const [files, options] = [recognitionOf(entering!.path.frontier!), recognitionOf(arrival!.path.frontier!)];
  assert.deepEqual([files.members.map(({ id }) => id), files.qualifiers.map(({ id }) => id)], [["urn:binding:row"], ["urn:locator:notes-file"]]);
  assert.deepEqual([options.members.map(({ id }) => id), options.qualifiers.map(({ id }) => id)], [["urn:binding:option"], ["urn:locator:rename"]]);
});

test("a path that continues another begins with every step of it exactly as it was, and what waited for its member comes after", () => {
  for (const [before, after] of [[entering, arrival], [arrival, selecting], [selecting, complete]] as const) {
    assert.deepEqual(after!.path.steps.slice(0, before!.path.steps.length), before!.path.steps);
  }
  const deferred = complete!.path.steps[arrival!.path.steps.length]!;
  assert.deepEqual([deferred.kind, deferred.kind === "state" && deferred.state.id], ["state", "urn:s:option"]);
  assert.equal(arrival!.path.steps.at(-1)!.id.endsWith("open-options"), true);
});

// What a change of which stays are checked, or of when their members are asked for, has to keep.
test("a member asked for later puts nothing in front of what was performed, and a Step that ends on a member asks for it", async () => {
  const cases = [
    // Nothing ever names the one row the panel holds, and nothing else is selected.
    await resolvePanel({ behind: { list: [["row"]] } }),
    // The row arrives beside another region, which goes on before the row is needed.
    await resolvePanel({ behind: { list: [["row", "pick"], ["picked"]], side: [["idle", "go"], ["gone"]] } }, ["open", "go", "pick"])
  ];
  for (const [first, second, ...more] of cases) {
    assert.deepEqual([first!.path.frontier && askedOf(first!.path.frontier), second!.path.frontier, more.length], ["urn:col:rows", undefined, 0]);
    assert.deepEqual(second!.path.steps.slice(0, first!.path.steps.length), first!.path.steps);
  }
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

const recordedPath = async (entries: readonly Acquisition[] | undefined) =>
  resolveEdJourneyPath(await loadUjgDocumentGraph(filesMenu), { journeyId: scenario, resolver: request.resolver!, ...(entries ? { acquired: entries, readingOrder: ["urn:t:option-border"] } : {}) });

test("what was read is recorded with the path, so that a path resolved again from it does the same without a page", async () => {
  const again = await recordedPath(acquired);
  assert.deepEqual(again.steps, complete!.path.steps);
  assert.equal(typeof again.source?.references?.resolution, "string");
  assert.equal(again.source?.references?.resolution, complete!.path.source?.references?.resolution);
  const unread = await recordedPath(undefined);
  assert.deepEqual([unread.frontier?.kind, unread.source?.references?.resolution], ["entering", undefined], "a path resolved without what a page showed stops, and has nothing to compare");
});

test("a recorded answer is given to the request it was read for and to no other, and none is missing or left over", async () => {
  await assert.rejects(recordedPath([]), /Nothing was recorded for urn:collection:files in .*: materialise again/);
  await assert.rejects(recordedPath(acquired.slice(0, -1)), /Nothing was recorded for the entry urn:selector:rename selects .*: materialise again/);
  await assert.rejects(recordedPath([...acquired, acquired.at(-1)!]), /What was recorded for the entry urn:selector:rename selects .* was never asked for: materialise again/);
  const [first, second, ...rest] = acquired;
  await assert.rejects(recordedPath([second!, first!, ...rest]), /What was recorded next was read for urn:collection:options .*, but urn:collection:files .* is asked for now: materialise again/);
  // The same place asked at another point of the resolution is another request.
  await assert.rejects(recordedPath([{ ...first!, at: first!.at + 1 }, second!, ...rest]), /What was recorded next was read for urn:collection:files .* is asked for now: materialise again/);
  await assert.rejects(recordedPath([{ ...first!, recognized: { value: "rename" } }, second!, ...rest]), /needs the members of a collection, and the value of a selection was recognized/);
});

test("a member supplied without a locator cannot be observed in or at, and is refused rather than guessed", async () => {
  const read = combinedInput(answered(0, files()), answered(1, options()));
  const recognition = read.recognition!.map((item) => ({ ...item, members: item.members.map(({ locator: _locator, ...member }) => member) }));
  const graph = await loadUjgDocumentGraph(filesMenu);
  assert.throws(() => resolveEdJourneyPath(graph, { journeyId: scenario, resolver: request.resolver!, representation: { ...read, recognition } }), /was recognized with no locator, so nothing can be observed in it or at it/);
});

// What one answer gives, and what is refused of it.
const model = buildUjgModel(await loadUjgDocumentGraph(filesMenu));
const answered = (index: 0 | 1 | 4, recognized: RecognizedMembers | RecognizedSelection, readingOrder: ReadingOrder = ["urn:t:option-border"]) =>
  acquiredInput(model, stages[index]!.path.frontier!.identity as ConcreteFrontier, recognized, readingOrder);
const structureOf = (index: 0 | 1 | 4, recognized: RecognizedMembers | RecognizedSelection, readingOrder?: ReadingOrder) => answered(index, recognized, readingOrder).structure!;

test("the structure a recognition gives rise to is the movement it enters, or the arrival a user is meant to have, and the order the page shows", () => {
  const [enteringFiles, arrivingAtMenu] = [structureOf(0, files()), structureOf(1, options())];
  assert.deepEqual(enteringFiles.movements!.map(({ transition, destinations }) => [transition, destinations.map(({ key }) => key)]), [["urn:t:select", ["report", "urn:locator:notes-file"]]]);
  assert.deepEqual(arrivingAtMenu.arrivals!.map(({ entry, members }) => [entry, members.map(({ key }) => key)]), [["urn:e:options", ["Open"]]]);
  // The members of a collection that declares one AdjacentTransition are in the order the page shows them, with known ends.
  assert.deepEqual(arrivingAtMenu.movements!.filter(({ direction }) => direction === "forward").map(({ source, destinations }) => [source.member, destinations.map(({ key }) => key)]),
    [["Open", ["Share"]], ["Share", ["Rename"]], ["Rename", ["Delete"]], ["Delete", []]]);
  assert.deepEqual(arrivingAtMenu.movements!.filter(({ direction }) => direction === "backward").map(({ source, destinations }) => [source.member, destinations.length]), [["Open", 0], ["Share", 1], ["Rename", 1], ["Delete", 1]]);
});

/** Resolves with `answers`, as a suite configured with `settings` does. */
const resolvedWith = async (answers: Readonly<Record<string, RecognizedMembers | RecognizedSelection>>, settings?: Record<string, unknown>) => {
  const { materialisation } = await compiler(settings);
  return materialisation!.resolvePath(filesMenu, scenario, request, async ({ frontier }) => answers[askedOf(frontier)]!);
};

test("members that may not be all there is give no order: where nothing says the ends, none is claimed", async () => {
  assert.equal(structureOf(1, { ...options(), complete: false }).movements, undefined);
  await assert.rejects(resolvedWith({ ...page, "urn:collection:options": { ...options(), complete: false } }), /incomplete recognition establishes neither the absence nor the uniqueness/);
});

test("a member is named by the locator the model declares for it, or by its accessible name, and members that cannot be told apart are refused", () => {
  assert.throws(() => answered(1, options(["Open", "Open"])), /cannot be told apart/);
  assert.throws(() => answered(1, { members: [{ locator: { role: "menuitem", features: {} }, matches: {} }], complete: true, arrival: { intended: 0 } }), /cannot be told apart/);
  const { arrival: _arrival, ...unsaid } = options();
  assert.throws(() => answered(1, unsaid), /Nothing says which member of urn:collection:options/);
  assert.throws(() => answered(1, options(["Open", "Share"], { intended: 2 })), /Nothing says which member of urn:collection:options/);
});

test("where focus is makes nothing of where a user is meant to arrive, and is not kept with what was read", async () => {
  const elsewhere = options(undefined, { intended: 0, focused: 2 });
  assert.deepEqual(structureOf(1, elsewhere).arrivals!.map(({ members }) => members.map(({ key }) => key)), [["Open"]]);
  const path = await resolvedWith({ ...page, "urn:collection:options": elsewhere });
  const kept = (path.acquired as readonly Acquisition[]).flatMap(({ recognized }) => "arrival" in recognized && recognized.arrival ? [recognized.arrival] : []);
  assert.ok(kept.length > 0);
  for (const arrived of kept) assert.deepEqual(arrived, { intended: 0 });
});

test("what was recognized is kept as it was found, and what disagrees with an expectation is never taken over it", async () => {
  const { recognition } = answered(0, files());
  assert.deepEqual(recognition!.map(({ collection, members }) => [collection, members.map(({ key, matches }) => [key, matches])]),
    [["urn:collection:files", files().members.map(({ matches }, index) => [index ? "urn:locator:notes-file" : "report", matches])]]);
  const { scope } = entering!.path.frontier!.identity as Extract<ConcreteFrontier, { kind: "entering" }>;
  const expected = { structure: { members: [{ collection: "urn:collection:files", scope, key: "gone" }] } };
  await assert.rejects(acquireEdJourneyPath(await loadUjgDocumentGraph(filesMenu), { journeyId: scenario, resolver: request.resolver!, representation: expected }, async () => files()),
    /disagrees with what was expected: Expected member gone of urn:collection:files is absent from completely recognized structure/);
  assert.deepEqual(expected.structure.members.map(({ key }) => key), ["gone"], "the expectation is not edited");
});

test("what an EntrySelector selects is asked of the object its Command is invoked on, and only a value that an EntryBinding declares selects an entry", () => {
  const asked = selecting!.path.frontier!;
  assert.ok("selection" in asked);
  assert.deepEqual([asked.selection.selector, located(asked.selection.target)], ["urn:selector:rename", ["menuitem in custom", "menuitem Rename in custom"]]);
  assert.deepEqual([asked.target.id, asked.target.entry.id], [selecting!.path.steps.at(-1)!.id, "urn:e:options"]);
  const selected = (value: string) => structureOf(4, { value }).selections!.map(({ source, selector, entries }) => [source.member, selector, entries]);
  assert.deepEqual(selected("rename"), [["Rename", "urn:selector:rename", ["urn:e:rename"]]]);
  assert.deepEqual(selected("rename-bulk"), [["Rename", "urn:selector:rename", ["urn:e:rename-bulk"]]]);
  // A value that no EntryBinding of an entry the selector may select declares selects nothing, whatever else it may open.
  assert.throws(() => selected("elsewhere"), /elsewhere is the EntryBinding of no entry that urn:selector:rename may select at urn:s:option, and a value that no EntryBinding declares selects no entry/);
  assert.throws(() => selected("start"), /start is the EntryBinding of no entry that urn:selector:rename may select/);
  assert.throws(() => selected("Rename"), /no entry that urn:selector:rename may select/, "nothing is made of what the value looks like");
});

test("a value that several entries of the selector declare selects none of them", async () => {
  const dir = await mkdtemp(join(tmpdir(), "selector-"));
  try {
    const ambiguous = join(dir, "files-menu.yamlld");
    await writeFile(ambiguous, (await readFile(filesMenu, "utf8")).replace("bindingValue: rename-bulk", "bindingValue: rename"));
    const several = buildUjgModel(await loadUjgDocumentGraph(ambiguous));
    assert.throws(() => acquiredInput(several, selecting!.path.frontier!.identity as ConcreteFrontier, { value: "rename" }), /rename is the EntryBinding of several entries that urn:selector:rename may select \(urn:e:rename, urn:e:rename-bulk\), so it selects none of them/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("members answer a gap of members, and the value of a selection answers a gap of a selection, and neither answers the other", () => {
  assert.throws(() => answered(4, files()), /needs the value that an object declares for the entry it selects, and members were recognized/);
  assert.throws(() => answered(1, { value: "rename" }), /needs the members of a collection, and the value of a selection was recognized/);
});

test("the order a page shows its members in is read only where the configuration names the AdjacentTransition that is the reading order", async () => {
  const borders = (readingOrder: ReadingOrder) => structureOf(1, options(), readingOrder).movements?.filter(({ transition }) => transition === "urn:t:option-border").length ?? 0;
  // A collection with one AdjacentTransition says nothing of how a page lays out its members, nor does the page of itself.
  // A name that the model does not declare is about another model.
  assert.deepEqual([borders([]), borders(["urn:t:elsewhere"]), borders(["urn:t:option-border"])], [0, 0, 8]);
  await assert.rejects(resolvedWith(page, {}), /no authorized movement within the Step reaches Rename/);
  // One that it declares as anything but an AdjacentTransition of a collection is refused.
  assert.throws(() => borders(["urn:t:select"]), /urn:t:select is named as a reading order, but is not an AdjacentTransition that a collection declares/);
  await assert.rejects(compiler({ readingOrder: "urn:t:option-border" }), /readingOrder must be an array of absolute IRIs/);
  await assert.rejects(compiler({ readingOrders: [] }), /readingOrders/);
});

test("a collection that was recognized empty contradicts a path that needs one of its members, and one that nothing was recognized of does not say so", () => {
  const empty = (recognized: Partial<RecognizedMembers> = {}): RecognizedMembers => ({ members: [], complete: true, ...recognized });
  assert.throws(() => answered(0, empty()), /urn:collection:files .* was recognized empty: no qualifying member \(empty\)/);
  assert.throws(() => answered(1, empty()), /urn:collection:options .* was recognized empty, which contradicts the arrival at one of its members that an entry into it makes/);
  // Members that may not be all there are is not an emptiness that was recognized: nothing is claimed of absence.
  assert.throws(() => answered(1, empty({ complete: false })), /Nothing says which member of urn:collection:options/);
  assert.equal(structureOf(0, empty({ complete: false })).movements![0]!.destinations.length, 0);
});
