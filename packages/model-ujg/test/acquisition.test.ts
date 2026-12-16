// What a page's answer makes of the representation a resolution goes on with, and how that lowers: the members a
// frontier asks for, the structure they give rise to and what is never rewritten, and the observations that are made
// inside the members around them. A scripted page answers, so that nothing here knows a browser.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { ResolvedAccessibleLocator, ResolvedObservationBinding } from "@journey-mesh/execution-model";
import type { PathFrontier, RecognizedMembers, RecognizedSelection } from "@journey-mesh/plugin";
import { loadUjgDocumentGraph } from "../src/imports.js";
import { resolveEdJourneyPath } from "../src/compile.js";
import type { RepresentationInput } from "../src/representation.js";
import { edContext } from "./ed-fixtures.js";
import { acquire, askedOf, compiler, exact, files, filesMenu, options, page, request, scenario } from "./support/files-page.js";
import { observable, withActor } from "./support/observable.js";

const stages = await acquire();
const [entering, arrival, selecting, complete] = stages;
/** What the last resolution was made with: everything the page showed. */
const finalRepresentation = complete!.representation as RepresentationInput;
/** The members a frontier asks for, which only one that is not about a selection does. */
const recognitionOf = (frontier: PathFrontier) => { if (!("recognition" in frontier)) throw new Error("the frontier asks for a selection"); return frontier.recognition; };

test("each frontier asks for the members of one collection or the entry of one selector, and what it is answered lets the path go on from there", () => {
  assert.deepEqual(stages.map(({ path }) => path.frontier && [askedOf(path.frontier), (path.frontier.identity as { kind: string }).kind, "recognition" in path.frontier && path.frontier.recognition.arrival]),
    [["urn:collection:files", "entering", false], ["urn:collection:options", "arrival", true], ["urn:selector:rename", "selection", false], undefined]);
  assert.deepEqual(stages.map(({ path }) => path.steps.length), [1, 4, 8, 13]);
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

/** A frame whose region `main` opens a panel of `regions`; the Journey `list` holds one row of a collection. */
async function panel(regions: Readonly<Record<string, readonly (readonly [string, string?])[]>>, select?: readonly string[]) {
  const journey = (name: string, states: readonly object[], transitions: readonly object[] = []) => ({
    id: `urn:j:${name}`, type: "Journey", defaultEntry: `urn:e:${name}`, states, transitions,
    entries: [{ id: `urn:e:${name}`, type: "JourneyEntry", state: (states[0] as { id: string }).id }]
  });
  const composite = (name: string, journeys: readonly string[]) => ({ id: `urn:s:${name}`, type: "CompositeState", label: name, subjourneys: journeys.map((item) => `urn:j:${item}`) });
  const move = (from: string, to: string, command: string) => ({ id: `urn:t:${command}`, type: "Transition", from: `urn:s:${from}`, to: `urn:s:${to}`, command: `urn:c:${command}` });
  // A region is its States in order, each with the command that leads on to the next, if any.
  const parts = Object.entries(regions).map(([name, states]) => journey(name, states.map(([state]) => ({ id: `urn:s:${state}`, type: "State" })),
    states.flatMap(([state, command], index) => (command ? [move(state, states[index + 1]![0], command)] : []))));
  const commands = ["open", ...Object.values(regions).flat().flatMap(([, command]) => command ?? [])];
  const document = withActor(observable({
    "@context": ["core", "graph", "observability", "operability", "scenario"].map(edContext), id: "urn:doc:panel", type: "UJGDocument",
    nodes: [
      journey("app", [composite("frame", ["main"])]),
      journey("main", [{ id: "urn:s:home", type: "State" }, composite("panel", Object.keys(regions))], [move("home", "panel", "open")]),
      ...parts,
      { id: "urn:col:rows", type: "StateCollection", label: "Rows", memberState: "urn:s:row" },
      ...commands.map((command) => ({ id: `urn:c:${command}`, type: "Command" })),
      { id: "urn:scenario:panel", type: "Scenario" }, { id: "urn:step:frame", type: "Step", scenario: "urn:scenario:panel", subject: "urn:s:frame" }
    ]
  }), "urn:j:app");
  // The acquiring boundary generates materialisations itself and refuses authored ones.
  const nodes = document.nodes.filter((node) => node.type !== "TransitionMaterialization" && node.type !== "ActivationStep");
  const dir = await mkdtemp(join(tmpdir(), "panel-"));
  try {
    const source = join(dir, "panel.jsonld");
    await writeFile(source, JSON.stringify({ ...document, nodes }));
    const rows = { complete: true, arrival: { intended: 0, focused: 0 }, members: ["one", "two"].map((accessibleName) => ({ locator: { role: "listitem", accessibleName, features: exact }, matches: {} })) };
    return await acquire({ "urn:col:rows": rows }, { resolver: { use: "scenario", options: select ? { select: select.map((command) => ({ command: `urn:c:${command}` })) } : {} } },
      { at: { source, scenario: "urn:scenario:panel" } });
  } finally { await rm(dir, { recursive: true, force: true }); }
}

// What a change of which stays are checked, or of when their members are asked for, has to keep.
test("a member asked for later puts nothing in front of what was performed, and a Step that ends on a member asks for it", async () => {
  const cases = [
    // Nothing ever names the one row the panel holds, and nothing else is selected.
    await panel({ list: [["row"]] }),
    // The row arrives beside another region, which goes on before the row is needed.
    await panel({ list: [["row", "pick"], ["picked"]], side: [["idle", "go"], ["gone"]] }, ["open", "go", "pick"])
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
const integrate = async (index: 0 | 1 | 2, recognized: RecognizedMembers | RecognizedSelection, representation?: unknown) => {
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

test("what an EntrySelector selects is asked of the object its Command is invoked on, and only a value that an EntryBinding declares selects an entry", async () => {
  const asked = selecting!.path.frontier!;
  assert.ok("selection" in asked);
  assert.deepEqual([asked.selection.selector, located(asked.selection.target)], ["urn:selector:rename", ["menuitem in custom", "menuitem Rename in custom"]]);
  assert.deepEqual([asked.target.id, asked.target.entry.id], [selecting!.path.steps.at(-1)!.id, "urn:e:options"]);
  const selected = async (value: string) => structureOf(await integrate(2, { value }, selecting!.representation)).selections!.map(({ source, selector, entries }) => [source.member, selector, entries]);
  assert.deepEqual(await selected("rename"), [["Rename", "urn:selector:rename", ["urn:e:rename"]]]);
  assert.deepEqual(await selected("rename-bulk"), [["Rename", "urn:selector:rename", ["urn:e:rename-bulk"]]]);
  // A value that no EntryBinding of an entry the selector may select declares selects nothing, whatever else it may open.
  await assert.rejects(integrate(2, { value: "elsewhere" }, selecting!.representation), /elsewhere is the EntryBinding of no entry that urn:selector:rename may select at urn:s:option, and a value that no EntryBinding declares selects no entry/);
  await assert.rejects(integrate(2, { value: "start" }, selecting!.representation), /start is the EntryBinding of no entry that urn:selector:rename may select/);
  await assert.rejects(integrate(2, { value: "Rename" }, selecting!.representation), /no entry that urn:selector:rename may select/, "nothing is made of what the value looks like");
});

test("a value that several entries of the selector declare selects none of them", async () => {
  const dir = await mkdtemp(join(tmpdir(), "selector-"));
  try {
    const ambiguous = join(dir, "files-menu.yamlld");
    await writeFile(ambiguous, (await readFile(filesMenu, "utf8")).replace("bindingValue: rename-bulk", "bindingValue: rename"));
    const { materialisation } = await compiler();
    await assert.rejects(materialisation!.integrate(ambiguous, selecting!.path.frontier!, { value: "rename" }, selecting!.representation), /rename is the EntryBinding of several entries that urn:selector:rename may select \(urn:e:rename, urn:e:rename-bulk\), so it selects none of them/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("members answer a gap of members, and the value of a selection answers a gap of a selection, and neither answers the other", async () => {
  await assert.rejects(integrate(2, files(), selecting!.representation), /needs the value that an object declares for the entry it selects, and members were recognized/);
  await assert.rejects(integrate(1, { value: "rename" }), /needs the members of a collection, and the value of a selection was recognized/);
});

test("the order a page shows its members in is read only where the configuration names the AdjacentTransition that is the reading order", async () => {
  const integrateWith = async (settings: Record<string, unknown>, recognized = options()) => {
    const { materialisation } = await compiler(settings);
    const withFiles = await materialisation!.integrate(filesMenu, stages[0]!.path.frontier!, files(), undefined);
    return { materialisation: materialisation!, integrated: await materialisation!.integrate(filesMenu, stages[1]!.path.frontier!, recognized, withFiles.representation) };
  };
  // A collection with one AdjacentTransition says nothing of how a page lays out its members, nor does the page of itself.
  const { materialisation, integrated } = await integrateWith({});
  assert.equal(structureOf(integrated).movements!.some(({ transition }) => transition === "urn:t:option-border"), false);
  await assert.rejects(materialisation.resolvePath(filesMenu, scenario, { ...request, representation: integrated.representation }), /no authorized movement within the Step reaches Rename/);
  // A name that the model does not declare is about another model.
  const other = await integrateWith({ readingOrder: ["urn:t:elsewhere"] });
  assert.deepEqual(other.integrated.representation, integrated.representation);
  // One that it declares as anything but an AdjacentTransition of a collection is refused.
  await assert.rejects(integrateWith({ readingOrder: ["urn:t:select"] }), /urn:t:select is named as a reading order, but is not an AdjacentTransition that a collection declares/);
  await assert.rejects(compiler({ readingOrder: "urn:t:option-border" }), /readingOrder must be an array of absolute IRIs/);
  await assert.rejects(compiler({ readingOrders: [] }), /readingOrders/);
  // Named, and showing every member, the order is the one the page showed.
  const named = await integrateWith({ readingOrder: ["urn:t:option-border"] });
  assert.equal(structureOf(named.integrated).movements!.filter(({ transition }) => transition === "urn:t:option-border").length, 8);
});

test("a collection that was recognized empty contradicts a path that needs one of its members, and one that nothing was recognized of does not say so", async () => {
  const empty = (recognized: Partial<RecognizedMembers> = {}): RecognizedMembers => ({ members: [], complete: true, ...recognized });
  await assert.rejects(integrate(0, empty()), /urn:collection:files .* was recognized empty: no qualifying member \(empty\)/);
  await assert.rejects(integrate(1, empty()), /urn:collection:options .* was recognized empty, which contradicts the arrival at one of its members that an entry into it makes/);
  // Members that may not be all there are is not an emptiness that was recognized: nothing is claimed of absence.
  await assert.rejects(integrate(1, empty({ complete: false })), /Nothing says which member of urn:collection:options/);
  assert.equal(structureOf(await integrate(0, empty({ complete: false }))).movements![0]!.destinations.length, 0);
});
