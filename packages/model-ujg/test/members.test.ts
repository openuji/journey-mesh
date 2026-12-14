// Member selection by a fixture, as every resolver shares it: the Scenario resolver, and one that knows nothing but the
// extension contract, take the same fixture to the same members by the same moves. Nothing here opens a browser.
import assert from "node:assert/strict";
import test from "node:test";

import { fixtureMembers, qualifyingDestinations, type ConcreteMember, type ProposedStep, type SearchLimits } from "../src/extension.js";
import type { ArrivalMembers } from "../src/graph/concrete.js";
import { loadUjgDocumentGraph } from "../src/imports.js";
import { scenarioAuthority } from "../src/planner/authority.js";
import { asKernelView, createKernel } from "../src/planner/kernel.js";
import { replay } from "../src/planner/replay.js";
import { scenarioResolver } from "../src/planner/resolvers/scenario/resolve.js";
import type { RepresentationInput } from "../src/representation.js";
import { buildUjgModel } from "../src/versions/ed/build.js";
import { borders, concreteFiles, fileRepresentation } from "./support/concrete.js";
import { graphOf } from "./support/graph.js";
import { modelWith } from "./support/model.js";
import { memberVisitor } from "./support/resolvers.js";

const files = buildUjgModel(await loadUjgDocumentGraph(concreteFiles));
const session = { personaId: "urn:persona", touchpointId: "urn:touchpoint" };
const toFile = { "urn:collection:files": "urn:fixture:locator:file-b" }, toRename = { "urn:collection:options": "urn:locator:rename" };

/** The moves of the one proposal, each as the member it leaves and the one it enters. */
const crossings = (steps: readonly ProposedStep[]) => steps.flatMap((step) => ("move" in step ? [`${step.move.from.member} > ${step.move.targetMember?.key}`] : []));

function visiting(members: unknown, representation: RepresentationInput = fileRepresentation(), limits?: SearchLimits) {
  const kernel = createKernel(files, representation);
  const resolver = memberVisitor({ entry: "urn:e:app", session }, limits);
  const proposals = resolver.resolve({ model: files, kernel: asKernelView(kernel), options: { members } });
  return { steps: proposals[0]!.steps, result: replay(files, resolver, proposals, kernel) };
}

function scenarioVisiting(members: unknown, representation: RepresentationInput = fileRepresentation()) {
  const kernel = createKernel(files, representation);
  const authority = scenarioAuthority(files, undefined, undefined, fixtureMembers(files, "Resolver scenario members", members));
  const resolver = scenarioResolver({}, authority);
  const proposals = resolver.resolve({ model: files, kernel });
  return { steps: proposals[0]!.steps, result: replay(files, resolver, proposals, kernel, authority) };
}

for (const [order, expected] of [[["a", "b", "c"], ["a > b", "delete > rename"]], [["c", "a", "b"], ["c > a", "a > b", "delete > rename"]]] as const) {
  test(`one fixture takes the Scenario resolver and a custom one to Rename on file b by the same moves (${order.join(",")})`, () => {
    const custom = visiting({ ...toFile, ...toRename }, fileRepresentation(order));
    const scenario = scenarioVisiting({ ...toFile, ...toRename }, fileRepresentation(order));
    assert.deepEqual(crossings(custom.steps), expected);
    const moves = (steps: readonly ProposedStep[]) => steps.flatMap((step) => ("move" in step ? [step.move] : []));
    assert.deepEqual(moves(scenario.steps).slice(0, expected.length), moves(custom.steps));
    // Both were replayed. The Scenario goes on with its Step; the custom resolver was asked for nothing more.
    assert.equal(custom.result.moves.length, expected.length);
    assert.ok(scenario.result.moves.some((move) => move.edge === "urn:t:submit"));
  });
}

test("a fixture asks only for what it names: an ObservableCondition is an intention of a Step, and no resolver's fixture", () => {
  assert.ok(files.observability.observableConditions.has("urn:condition:rename"));
  assert.deepEqual(crossings(visiting(toFile).steps), ["a > b"]);
  assert.deepEqual(crossings(scenarioVisiting(toFile).steps).slice(0, 2), ["a > b", "delete > rename"]);
  assert.deepEqual(crossings(visiting(undefined).steps), []);
  assert.throws(() => visiting({ "urn:condition:rename": "urn:locator:rename" }), /Resolver member-visitor members: unknown StateCollection urn:condition:rename/);
  assert.throws(() => visiting({ "urn:collection:files": "urn:condition:rename" }), /Resolver member-visitor members: unknown locator urn:condition:rename/);
  assert.throws(() => visiting(["urn:collection:files"]), /Resolver member-visitor members must map StateCollection IRIs to locator IRIs/);
});

test("both resolvers refuse a member that is not recognized, not unique or not reachable, each within its own extent", () => {
  const supplied = fileRepresentation();
  const recognizing = (matches: Readonly<Record<string, boolean>>) => supplied.recognition!.map((item) => item.collection === "urn:collection:files" ? { ...item, members: item.members.map((member) => ({ ...member, matches })) } : item);
  const disconnected = { ...supplied, structure: { ...supplied.structure, movements: supplied.structure!.movements!.filter((item) => item.transition !== "urn:t:row-border") } };
  for (const [visit, extent] of [[visiting, "the session"], [scenarioVisiting, "the Step"]] as const) {
    assert.throws(() => visit(toFile, { ...supplied, recognition: recognizing({}) }), /Unresolved member requirement urn:collection:files: no established qualifying member/);
    assert.throws(() => visit(toFile, { ...supplied, recognition: recognizing({ "urn:fixture:locator:file-b": true }) }), /Ambiguous member requirement urn:collection:files: 3 qualifying members/);
    assert.throws(() => visit(toFile, disconnected), new RegExp(`Unreachable member requirement urn:collection:files: no authorized movement within ${extent} reaches b$`));
  }
  const far = fileRepresentation(["c", "a", "b"]);
  for (const [limits, limit] of [[{ maxDepth: 1, maxConfigurations: 512 }, "depth"], [{ maxDepth: 64, maxConfigurations: 2 }, "configurations"]] as const) {
    assert.throws(() => visiting(toFile, far, limits), new RegExp(`Unresolved member requirement urn:collection:files: the search for b stopped at its limit of ${limit}$`));
  }
});

test("the way to a member stays among the members, even where leaving them would be shorter", () => {
  const model = modelWith({ observability: { locators: new Map([["is-d", { id: "is-d", kind: "custom" as const }]]) }, graph: graphOf({
    list: { entries: { list: "row" }, states: { row: {}, search: {} }, transitions: { leave: { from: "row", to: "search" }, find: { from: "search", to: "row" } } }
  }, { collections: { rows: { member: "row", memberTransitions: { border: { kind: "adjacent", from: "row", to: "row" } } } } }) });
  const scope = [{ journey: "list" }];
  const rows = ["a", "b", "c", "d"].map((key) => ({ collection: "rows", scope, key }));
  const kernel = createKernel(model, {
    structure: { arrivals: [{ entry: "list", scope, members: [rows[0]!] }], movements: [...borders("row", rows, "border"), { source: { scope, vertex: "search" }, transition: "find", destinations: [rows[3]!] }] },
    recognition: [{ collection: "rows", scope, members: rows.map(({ key }) => ({ key, matches: { "is-d": key === "d" } })) }]
  });
  const [proposal] = memberVisitor({ entry: "list", session }).resolve({ model, kernel, options: { members: { rows: "is-d" } } });
  assert.deepEqual(crossings(proposal!.steps), ["a > b", "b > c", "c > d"]);
});

/** A lobby that opens onto rows, each with a card of items. The Scenario's Step is at the lobby's page. */
const graph = graphOf({
  page: { entries: { page: "lobby" }, states: { lobby: {} }, composites: { frame: ["list"] }, transitions: { open: { from: "lobby", to: "frame" } } },
  list: { entries: { list: "row" }, composites: { row: ["card"] } },
  card: { entries: { card: "item" }, states: { item: {} } },
  home: { entries: { home: "start" }, composites: { start: ["note"] } },
  note: { entries: { note: "text" }, states: { text: {} } }
}, { collections: { rows: { member: "row", memberTransitions: {} }, items: { member: "item", memberTransitions: {} } } });
const step = { id: "step", scenario: "scenario", subject: "start", subjectKind: "composite" as const };
const locators = new Map(["is-b", "is-y"].map((id) => [id, { id, kind: "custom" as const }]));
const pageModel = (conditions: readonly string[] = []) => modelWith({
  graph, scenario: { scenarios: new Map([["scenario", { id: "scenario", steps: ["step"] }]]), steps: new Map([["step", { ...step, conditions }]]) },
  observability: { locators, observableConditions: new Map([["wants-b", { id: "wants-b", collection: "rows", locators: ["is-b"] }]]) },
  surface: { personas: new Map([["p", { id: "p", touchpoints: ["tp"] }]]), touchpoints: new Map([["tp", { id: "tp", journeys: ["home", "page"] }]]) }
});

test("of one movement's arrivals, those qualify whose every member the fixture has a say in is the one it asks for", () => {
  const listScope = [{ journey: "page" }, { journey: "list", via: "frame" }];
  const cardScope = (row: string) => [listScope[0]!, { ...listScope[1]!, member: { collection: "rows", key: row } }, { journey: "card", via: "row" }];
  const at = (collection: string, scope: ConcreteMember["scope"], keys: readonly string[]) => keys.map((key) => ({ collection, scope, key }));
  const arrivals: readonly ArrivalMembers[] = [
    { entry: "list", scope: listScope, members: at("rows", listScope, ["a", "b"]) },
    ...["a", "b"].map((row) => ({ entry: "card", scope: cardScope(row), members: at("items", cardScope(row), ["x", "y"]) }))
  ];
  const recognized = (collection: string, scope: ConcreteMember["scope"], locator: string, keys: readonly string[]) =>
    ({ collection, scope, members: keys.map((key) => ({ key, matches: { [locator]: locator === `is-${key}` } })) });
  const model = pageModel();
  const kernel = createKernel(model, { structure: { arrivals }, recognition: [recognized("rows", listScope, "is-b", ["a", "b"]), ...["a", "b"].map((row) => recognized("items", cardScope(row), "is-y", ["x", "y"]))] });
  const choosing = (members: Readonly<Record<string, string>>) =>
    qualifyingDestinations(kernel.representation.recognition, kernel.permittedMoves(kernel.open({ entry: "page" })), fixtureMembers(model, "Fixture", members)).map((candidate) => candidate.arrivals!.map(({ key }) => key).join("/"));
  assert.deepEqual(choosing({ rows: "is-b" }), ["b/x", "b/y"]);
  assert.deepEqual(choosing({ rows: "is-b", items: "is-y" }), ["b/y"]);
  assert.deepEqual(choosing({}), []);
});

test("a resolver only proposes: replay refuses a Scenario that never met its fixture or an intended ObservableCondition", () => {
  const replaying = (conditions: readonly string[], members: Readonly<Record<string, string>>) => {
    const model = pageModel(conditions);
    const kernel = createKernel(model);
    const authority = scenarioAuthority(model, undefined, undefined, fixtureMembers(model, "Fixture", members));
    const resolver = scenarioResolver({}, authority);
    return replay(model, resolver, resolver.resolve({ model, kernel }), kernel, authority);
  };
  assert.equal(replaying([], {}).moves.length, 0);
  assert.throws(() => replaying([], { rows: "is-b" }), /unreachable fixture member requirement rows/);
  assert.throws(() => replaying(["wants-b"], {}), /unresolved ObservableCondition wants-b: no qualifying member was established/);
});
