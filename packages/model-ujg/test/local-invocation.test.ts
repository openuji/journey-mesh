// Local invocation constraints: an invocation holds its suspended source and the CompositeStates around it, and nothing
// else. Available siblings move, a sibling's exit defers the continuation of a retained CompositeState until the
// invocation completes, and a cancellation discards it. Independent invocations each hold only their own, so they
// start, move and complete in any order, and a CompositeState several retain is released by the last of them.
import assert from "node:assert/strict";
import test from "node:test";

import { compileUjgJourneyPlan, loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "../src/index.js";
import { type Configuration, invokingSource, type JourneyOccurrence, scopesOf } from "../src/graph/configuration.js";
import { conflicts } from "../src/graph/footprint.js";
import { activateRoot, type OpenRef, removeJourney, replaceVertex } from "../src/graph/scope.js";
import { createKernel, type SemanticKernel } from "../src/planner/kernel.js";
import { resolveMove } from "../src/planner/walk.js";
import { buildUjgModel } from "../src/versions/ed/build.js";
import { occurrenceOnce } from "../src/planner/resolvers/scenario/progression.js";
import { walk, type WalkPolicies } from "../src/planner/resolvers/scenario/resolve.js";
import { roundRobin } from "../src/planner/resolvers/scenario/scheduling.js";
import { composites, departsWhole, driving, movements, occurrenceOf, occurrencesOf, rejected, shape, verified } from "./support/configurations.js";
import { edContext, find } from "./ed-fixtures.js";
import { readFixture } from "./support/observable.js";

type Json = Record<string, unknown>;

const semantics = (name: string) => new URL(`./fixtures/ed/semantics/${name}.yamlld`, import.meta.url);
const kernelOf = async (source: URL | UjgDocument) => {
  const model = buildUjgModel(await loadUjgDocumentGraph(source));
  const kernel = createKernel(model);
  return { model, kernel, ...driving(kernel) };
};
const invocation = await kernelOf(semantics("invocation"));
const nested = await kernelOf(semantics("nested-invocation"));
const cancellation = await kernelOf(semantics("cancellation"));
const defaults: WalkPolicies = { progression: occurrenceOnce, scheduling: roundRobin };

const unsupported = (message: RegExp) => (error: unknown) =>
  error instanceof UjgCompileError && error.code === "unsupported-feature" && message.test(error.message);
const permittedEdges = (kernel: SemanticKernel, configuration: Configuration) => kernel.permittedMoves(configuration).map((item) => item.edge).sort();
const denial = (kernel: SemanticKernel, configuration: Configuration, edge: string) =>
  kernel.denialFor(configuration, kernel.candidates(configuration).find((item) => item.edge === edge)!)?.kind;

const page = (body: string, footer = "urn:e:footer-exit"): OpenRef => ({ entry: "urn:e:site", select: { "urn:j:body": body, "urn:j:footer": footer } });

test("a sibling's exit during an invocation defers the retained CompositeState's continuation until the invocation completes", () => {
  const { kernel, reach, take } = invocation;
  const exited = reach(page("urn:e:body-wizard-summary"), "urn:inv:wizard-summary", "urn:t:footer-exit");
  assert.equal(occurrenceOf(exited, "urn:j:footer").status, "exited");
  assert.equal(denial(kernel, exited, "urn:t:footer-left"), "constraint");
  const waiting = kernel.candidates(exited).find((item) => item.edge === "urn:t:footer-left")!;
  assert.deepEqual([waiting.supported, waiting.reason], [true, undefined], "retention denies permission, not support");
  assert.throws(() => kernel.apply(exited, waiting), /urn:t:footer-left at o\d+ is not permitted while invocation urn:inv:wizard-summary/);
  assert.equal(kernel.completionBlocker(exited)?.kind, "constraint", "a deferred continuation is not pending");
  assert.deepEqual(permittedEdges(kernel, exited), ["urn:t:step-summary"]);

  // The invoked Journey goes on, through its own required continuation, while the page's one stays deferred.
  const summary = ["urn:t:step-summary", "urn:t:dlg-to-summary"].reduce(take, exited);
  assert.equal(denial(kernel, summary, "urn:t:footer-left"), "constraint");

  const returned = take(summary, "urn:t:summary-close");
  assert.equal(occurrenceOf(returned, "urn:j:footer").status, "exited");
  assert.equal(kernel.completionBlocker(returned)?.kind, "required");
  assert.deepEqual(permittedEdges(kernel, returned), ["urn:t:footer-left"], "the released continuation takes precedence");
  assert.deepEqual(shape(take(returned, "urn:t:footer-left")), ["urn:j:site urn:s:away active root"]);
});

test("a cancellation that leaves the retained CompositeState discards the deferred continuation", () => {
  const { kernel, reach, take } = invocation;
  const exited = reach(page("urn:e:body-outgoing"), "urn:inv:outgoing", "urn:t:footer-exit");
  assert.equal(denial(kernel, exited, "urn:t:footer-left"), "constraint");
  const departed = take(exited, "urn:out:escape");
  assert.deepEqual([shape(departed), composites(departed)], [["urn:j:other urn:s:other active root"], []]);
  assert.deepEqual(kernel.candidates(departed).map((item) => item.edge), ["urn:t:other-close"]);
});

test("a continuation of the CompositeState around the innermost invocation waits for it, then completes the outer one", () => {
  const { kernel, reach, take } = nested;
  const framed: OpenRef = { entry: "urn:e:framed" };
  const opened = kernel.open(framed);
  const reviewed = reach(framed, "urn:inv:settings", "urn:t:panels", "urn:inv:ask", "urn:t:read", "urn:t:reviewed");
  assert.equal(denial(kernel, reviewed, "urn:t:panels-done"), "constraint");
  assert.deepEqual(permittedEdges(kernel, reviewed), ["urn:t:answer", "urn:t:status"]);

  const answered = take(reviewed, "urn:t:answer");
  assert.deepEqual(permittedEdges(kernel, answered), ["urn:t:panels-done"]);
  const done = take(answered, "urn:t:panels-done");
  assert.deepEqual([done.journeys.size, shape(done)], [opened.journeys.size, shape(opened)]);
  assert.deepEqual(done.journeys.get(occurrenceOf(opened, "urn:j:member").id), occurrenceOf(opened, "urn:j:member"));
});

const entry = (id: string, state: string) => ({ id, type: "JourneyEntry", state });
const state = (id: string, extra: Json = {}) => ({ id, type: "State", ...extra });
const composite = (id: string, subjourneys: readonly string[]) => ({ id, type: "CompositeState", label: id, subjourneys });
const journey = (name: string, states: readonly Json[], extra: Json = {}) =>
  ({ id: `urn:j:${name}`, type: "Journey", entries: [entry(`urn:e:${name}`, String(states[0]!.id))], states, ...extra });
const exit = (name: string) => [{ id: `urn:x:${name}`, type: "JourneyExit" }];
const step = (id: string, from: string, to: string, extra: Json = {}) => ({ id, type: "Transition", from, to, command: "urn:c:go", ...extra });
const continuation = (id: string, from: string, fromExit: string, to: string) => ({ id, type: "Transition", from, fromExit, to });
const entering = (type: string, id: string, toEntry: string) => ({ id, type, toEntry, command: "urn:c:go" });

// An outer CompositeState {Host, Peer, Nav} whose Host is itself a CompositeState {Source, Right}: Source invokes Help,
// Peer is a nested CompositeState whose continuation reaches Peer's own exit, and Nav selects entries of its siblings.
const layered = await kernelOf({
  "@context": [edContext("core"), edContext("graph")], id: "urn:layered", type: "UJGDocument",
  nodes: [
    journey("root", [composite("urn:s:outer", ["urn:j:host", "urn:j:peer", "urn:j:nav"]), state("urn:s:after")],
      { transitions: [continuation("urn:t:outer-done", "urn:s:outer", "urn:x:peer", "urn:s:after")] }),
    journey("host", [composite("urn:s:inner", ["urn:j:source", "urn:j:right"]), state("urn:s:inner-after")], {
      defaultEntry: "urn:e:host",
      entries: [entry("urn:e:host", "urn:s:inner"), entry("urn:e:host-after", "urn:s:inner-after")],
      transitions: [continuation("urn:t:inner-done", "urn:s:inner", "urn:x:right", "urn:s:inner-after")]
    }),
    journey("source", [state("urn:s:source", { toEntryTransitions: [entering("InvokingTransition", "urn:inv:help", "urn:e:help")] })]),
    journey("right", [state("urn:s:right")], { exits: exit("right"), transitions: [step("urn:t:right", "urn:s:right", "urn:x:right")] }),
    journey("peer", [composite("urn:s:deep", ["urn:j:leaf"]), state("urn:s:flat")], {
      defaultEntry: "urn:e:peer",
      entries: [entry("urn:e:peer", "urn:s:deep"), entry("urn:e:flat", "urn:s:flat")],
      exits: exit("peer"),
      transitions: [continuation("urn:t:peer-done", "urn:s:deep", "urn:x:leaf", "urn:x:peer")]
    }),
    journey("leaf", [state("urn:s:leaf"), state("urn:s:leaf-2")],
      { exits: exit("leaf"), transitions: [step("urn:t:leaf-step", "urn:s:leaf", "urn:s:leaf-2"), step("urn:t:leaf", "urn:s:leaf-2", "urn:x:leaf")] }),
    journey("nav", [state("urn:s:nav", { toEntryTransitions: [
      entering("CompositionTransition", "urn:ct:flatten", "urn:e:flat"), entering("CompositionTransition", "urn:ct:reset-host", "urn:e:host-after")
    ] })]),
    journey("help", [state("urn:s:help")], { exits: exit("help"), transitions: [step("urn:t:close", "urn:s:help", "urn:x:help")] }),
    { id: "urn:c:go", type: "Command" }
  ]
} as unknown as UjgDocument);

const layeredStart: OpenRef = { entry: "urn:e:root" };
const invoked = () => layered.reach(layeredStart, "urn:inv:help");

test("availability follows actual occurrences: nested cousins move, a CompositionTransition moves only available siblings", () => {
  const { kernel, take } = layered;
  const during = invoked();
  assert.deepEqual(permittedEdges(kernel, during), ["urn:ct:flatten", "urn:t:close", "urn:t:leaf-step", "urn:t:right"]);
  assert.equal(denial(kernel, during, "urn:ct:reset-host"), "unsupported");
  assert.match(kernel.candidates(during).find((item) => item.edge === "urn:ct:reset-host")!.reason!,
    /^leaving suspended source o\d+ while invocation urn:inv:help \(o\d+\) is active is not supported$/);

  const flattened = take(during, "urn:ct:flatten");
  assert.equal(occurrenceOf(flattened, "urn:j:peer").vertex, "urn:s:flat");
  assert.equal(flattened.journeys.get(occurrenceOf(during, "urn:j:source").id), occurrenceOf(during, "urn:j:source"));
  assert.equal(occurrenceOf(take(flattened, "urn:t:close"), "urn:j:peer").vertex, "urn:s:flat");
});

test("a continuation outside the retained CompositeStates is required at once; a retained one waits for the invocation", () => {
  const { kernel, take } = layered;
  const reached = ["urn:t:leaf-step", "urn:t:leaf"].reduce(take, invoked());
  assert.deepEqual(permittedEdges(kernel, reached), ["urn:t:peer-done"], "an available continuation precedes the invocation's moves");
  const exited = take(reached, "urn:t:peer-done");
  assert.equal(denial(kernel, exited, "urn:t:outer-done"), "constraint");
  const returned = take(exited, "urn:t:close");
  assert.deepEqual(permittedEdges(kernel, returned), ["urn:t:outer-done"]);
  assert.deepEqual(shape(take(returned, "urn:t:outer-done")), ["urn:j:root urn:s:after active root"]);
});

test("ending one invocation that releases continuations at several sources is unsupported, never ordered arbitrarily", () => {
  const { kernel, take } = layered;
  const both = ["urn:t:leaf-step", "urn:t:leaf", "urn:t:peer-done", "urn:t:right"].reduce(take, invoked());
  assert.deepEqual(["urn:t:outer-done", "urn:t:inner-done"].map((edge) => denial(kernel, both, edge)), ["constraint", "constraint"]);
  const returned = take(both, "urn:t:close");
  assert.throws(() => kernel.permittedMoves(returned), unsupported(/Required exit continuations are pending at several sources/));
  assert.throws(() => kernel.completionBlocker(returned), unsupported(/pending at several sources/));
});

test("a sibling's own InvokingTransition is an independent invocation beside the one along the chain", async () => {
  const document = await readFixture(semantics("nested-invocation"));
  const status = find(document, "urn:s:status");
  status.toEntryTransitions = [...status.toEntryTransitions as unknown[], entering("InvokingTransition", "urn:inv:status-ask", "urn:e:ask")];
  const { kernel, reach, take } = await kernelOf(document as unknown as UjgDocument);
  const during = reach({ entry: "urn:e:framed" }, "urn:inv:settings");
  assert.equal(kernel.candidates(during).find((item) => item.edge === "urn:inv:status-ask")!.supported, true);
  assert.deepEqual(kernel.completionBlocker(take(during, "urn:inv:status-ask"))?.kind, "constraint");
  // Nesting along the chain is unaffected.
  take(take(during, "urn:inv:confirm"), "urn:inv:again");
});

test("a sibling's exit conflicts with the sibling its future continuation would remove, not with the invocation", async () => {
  const document = await readFixture(semantics("invocation"));
  const pageState = find(document, "urn:s:page");
  (pageState.subjourneys as string[]).push("urn:j:other");
  const { model, kernel, reach } = await kernelOf(document as unknown as UjgDocument);
  const during = reach(page("urn:e:body"), "urn:inv:share");
  const footprint = (edge: string) => kernel.footprint(during, kernel.candidates(during).find((item) => item.edge === edge)!);
  assert.equal(conflicts(footprint("urn:t:footer-exit"), footprint("urn:t:close")), false);
  assert.equal(conflicts(footprint("urn:t:footer-exit"), footprint("urn:t:other-close")), true);
  const scope = occurrenceOf(during, "urn:j:site").vertexOccurrence;
  assert.throws(() => walk(model, during, scope, defaults), unsupported(/Unresolved schedule: urn:t:footer-exit .* and urn:t:other-close/));
});

test("the default Scenario walk completes an invocation with available sibling work and a continuation", async () => {
  // The default progression takes no optional movement it cannot order: the document leaves Preferences out of Notifications.
  const document = await readFixture(new URL("./fixtures/ed/executable/account-notifications.yamlld", import.meta.url)) as { nodes: Json[] };
  delete find(document, "urn:state:inbox").toEntryTransitions;
  document.nodes = document.nodes.filter((node) => !String(node.id).startsWith("urn:material:open-preferences"));
  const plan = await compileUjgJourneyPlan(document as unknown as UjgDocument, { journeyId: "urn:scenario:close" });
  assert.deepEqual(plan.operations.filter((operation) => operation.kind !== "state").map((operation) => operation.source!.references!.graphNodeId),
    ["urn:inv:settings", "urn:t:close", "urn:t:read", "urn:t:clear", "urn:t:all-clear"]);
});

test("integrity verification rejects a sibling movement that ends the invocation, replaces its source or leaves its retained scope", () => {
  const { model, kernel, reach, permitted } = invocation;
  const before = reach(page("urn:e:body", "urn:e:footer-active"), "urn:inv:share");
  const candidate = permitted(before, "urn:t:footer-step");
  const after = kernel.apply(before, candidate);
  const situation = { model: model.graph, before, candidate };
  assert.equal(verified(situation, after), after);
  const scope = occurrenceOf(before, "urn:j:site").vertexOccurrence;
  const withoutScope = { ...after, composites: new Map([...after.composites].filter(([id]) => id !== scope)) };

  rejected(situation, removeJourney(after, occurrenceOf(before, "urn:j:dialog").id), /would end invocation urn:inv:share/);
  rejected(situation, replaceVertex(model.graph, after, occurrenceOf(before, "urn:j:body").id, { vertex: "urn:s:home" }), /would leave or replace the retained source/);
  rejected(situation, withoutScope, /would leave a CompositeState retained by invocation urn:inv:share \(o\d+\) without a departure from it$/);
});

// Independent branches: a CompositeState {A, B, C} whose A and B each invoke the same Help Journey and whose C exits, with
// a continuation to After. Help may invoke Inner, or depart to Away.
const branches = await kernelOf({
  "@context": [edContext("core"), edContext("graph")], id: "urn:branches", type: "UJGDocument",
  nodes: [
    journey("root", [composite("urn:s:app", ["urn:j:a", "urn:j:b", "urn:j:c"]), state("urn:s:after")],
      { transitions: [continuation("urn:t:done", "urn:s:app", "urn:x:c", "urn:s:after")] }),
    journey("a", [state("urn:s:a", { toEntryTransitions: [entering("InvokingTransition", "urn:inv:ha", "urn:e:help")] }), state("urn:s:a2")],
      { transitions: [step("urn:t:a-next", "urn:s:a", "urn:s:a2")] }),
    journey("b", [state("urn:s:b", { toEntryTransitions: [entering("InvokingTransition", "urn:inv:hb", "urn:e:help")] }), state("urn:s:b2")],
      { transitions: [step("urn:t:b-next", "urn:s:b", "urn:s:b2")] }),
    journey("c", [state("urn:s:c"), state("urn:s:c2")],
      { exits: exit("c"), transitions: [step("urn:t:c-step", "urn:s:c", "urn:s:c2"), step("urn:t:c-exit", "urn:s:c2", "urn:x:c")] }),
    journey("help", [state("urn:s:help", { toEntryTransitions: [entering("InvokingTransition", "urn:inv:inner", "urn:e:inner"), entering("OutgoingTransition", "urn:out:away", "urn:e:away")] }), state("urn:s:help2")],
      { exits: exit("help"), transitions: [step("urn:t:help-step", "urn:s:help", "urn:s:help2"), step("urn:t:help-close", "urn:s:help2", "urn:x:help")] }),
    journey("inner", [state("urn:s:inner")], { exits: exit("inner"), transitions: [step("urn:t:inner-close", "urn:s:inner", "urn:x:inner")] }),
    journey("away", [state("urn:s:away")]),
    journey("other", [state("urn:s:other", { toEntryTransitions: [entering("InvokingTransition", "urn:inv:other-inner", "urn:e:inner")] })]),
    { id: "urn:c:go", type: "Command" }
  ]
} as unknown as UjgDocument);

const rooted: OpenRef = { entry: "urn:e:root" };
const bothInvoked = () => ["urn:inv:ha", "urn:inv:hb"].reduce(branches.take, branches.kernel.open(rooted));
/** The Help occurrence an InvokingTransition started, and the Inner one that Help occurrence invoked. */
const helpOf = (configuration: Configuration, invocation: string) => [...configuration.journeys.values()].find((item) => item.invokedFrom?.edge === invocation)!;
const innerOf = (configuration: Configuration, invocation: string) =>
  occurrencesOf(configuration, "urn:j:inner").find((item) => item.invokedFrom!.source === helpOf(configuration, invocation).vertexOccurrence)!;
/** `edge` taken by `occurrence`, which the one same-named movement of another occurrence must not stand in for. */
function takeBy(configuration: Configuration, occurrence: JourneyOccurrence, edge: string): Configuration {
  const candidate = branches.kernel.permittedMoves(configuration).find((item) => item.edge === edge && item.source === occurrence.id);
  assert.ok(candidate, `${edge} is not permitted at ${occurrence.id}`);
  return branches.kernel.apply(configuration, candidate);
}
const completeHelp = (configuration: Configuration, invocation: string) =>
  ["urn:t:help-step", "urn:t:help-close"].reduce((current, edge) => takeBy(current, helpOf(configuration, invocation), edge), configuration);
const branchOrders = [["ha", "hb", "a", "b"], ["hb", "ha", "b", "a"]] as const;

test("independent invocations start in either order, each holding its own source and retaining the same CompositeState", () => {
  const { kernel } = branches;
  const expected = [
    "urn:j:a urn:s:a active", "urn:j:b urn:s:b active", "urn:j:c urn:s:c active", "urn:j:root urn:s:app active root",
    "urn:j:help urn:s:help active root by urn:inv:ha", "urn:j:help urn:s:help active root by urn:inv:hb"
  ].sort();
  const during = bothInvoked();
  assert.deepEqual(shape(during), expected);
  assert.deepEqual(shape(["urn:inv:hb", "urn:inv:ha"].reduce(branches.take, kernel.open(rooted))), expected);
  assert.notEqual(helpOf(during, "urn:inv:ha").id, helpOf(during, "urn:inv:hb").id, "one Journey definition, two occurrences");
  assert.deepEqual(permittedEdges(kernel, during), ["urn:inv:inner", "urn:inv:inner", "urn:t:c-step", "urn:t:help-step", "urn:t:help-step"]);
  assert.equal(kernel.completionBlocker(during)?.kind, "constraint");
});

for (const [first, second, resumed, other] of branchOrders) {
  test(`completing ${first} before ${second} resumes only its own source while the other branch goes on`, () => {
    const { kernel, take } = branches;
    const opened = kernel.open(rooted);
    const during = take(bothInvoked(), "urn:t:c-step");
    const stepped = takeBy(during, helpOf(during, `urn:inv:${second}`), "urn:t:help-step");
    const returned = completeHelp(stepped, `urn:inv:${first}`);

    assert.deepEqual(occurrenceOf(returned, `urn:j:${resumed}`), occurrenceOf(opened, `urn:j:${resumed}`), "the exact retained source resumes");
    assert.deepEqual(helpOf(returned, `urn:inv:${second}`), helpOf(stepped, `urn:inv:${second}`));
    assert.deepEqual(occurrenceOf(returned, `urn:j:${other}`), occurrenceOf(opened, `urn:j:${other}`), "the other source stays suspended");
    assert.equal(occurrenceOf(returned, "urn:j:c").vertex, "urn:s:c2", "sibling progress is kept");
    assert.equal(kernel.candidates(returned).some((item) => item.source === occurrenceOf(returned, `urn:j:${other}`).id), false);
    const blocker = kernel.completionBlocker(returned);
    assert.deepEqual([blocker?.kind, blocker?.kind === "constraint" ? blocker.scope : undefined], ["constraint", helpOf(returned, `urn:inv:${second}`).id]);

    const moved = take(returned, `urn:t:${resumed}-next`);
    assert.equal(occurrenceOf(moved, `urn:j:${resumed}`).vertex, `urn:s:${resumed}2`, "the resumed source moves while the other invocation is active");
    const done = takeBy(moved, helpOf(moved, `urn:inv:${second}`), "urn:t:help-close");
    assert.deepEqual(occurrenceOf(done, `urn:j:${other}`), occurrenceOf(opened, `urn:j:${other}`));
    assert.equal(kernel.completionBlocker(done), undefined);
  });

  test(`a continuation of the CompositeState both invocations retain waits for ${first} and ${second}, then is required`, () => {
    const { kernel, take } = branches;
    const exited = ["urn:t:c-step", "urn:t:c-exit"].reduce(take, bothInvoked());
    assert.equal(denial(kernel, exited, "urn:t:done"), "constraint");
    assert.equal(kernel.candidates(exited).find((item) => item.edge === "urn:t:done")!.supported, true);

    const released = completeHelp(exited, `urn:inv:${first}`);
    assert.equal(denial(kernel, released, "urn:t:done"), "constraint", "the other invocation still retains it");
    assert.equal(kernel.completionBlocker(released)?.kind, "constraint");

    const last = completeHelp(released, `urn:inv:${second}`);
    assert.deepEqual([permittedEdges(kernel, last), kernel.completionBlocker(last)?.kind], [["urn:t:done"], "required"]);
    assert.deepEqual(shape(take(last, "urn:t:done")), ["urn:j:root urn:s:after active root"]);
  });
}

test("a nested return in one branch restores its own Help occurrence while the other branch, nested or not, stays active", () => {
  const { kernel, take } = branches;
  const during = bothInvoked();
  const nested = takeBy(during, helpOf(during, "urn:inv:ha"), "urn:inv:inner");
  assert.deepEqual(permittedEdges(kernel, nested), ["urn:inv:inner", "urn:t:c-step", "urn:t:help-step", "urn:t:inner-close"]);
  assert.deepEqual(shape(takeBy(nested, innerOf(nested, "urn:inv:ha"), "urn:t:inner-close")), shape(during));
  assert.deepEqual(helpOf(takeBy(nested, innerOf(nested, "urn:inv:ha"), "urn:t:inner-close"), "urn:inv:ha"), helpOf(during, "urn:inv:ha"));

  const twice = takeBy(nested, helpOf(nested, "urn:inv:hb"), "urn:inv:inner");
  assert.equal(occurrencesOf(twice, "urn:j:inner").length, 2);
  const second = takeBy(twice, innerOf(twice, "urn:inv:hb"), "urn:t:inner-close");
  assert.deepEqual([occurrencesOf(second, "urn:j:inner").length, helpOf(second, "urn:inv:hb")], [1, helpOf(during, "urn:inv:hb")]);
  const first = takeBy(second, innerOf(second, "urn:inv:ha"), "urn:t:inner-close");
  assert.deepEqual(shape(first), shape(during));
  assert.equal(kernel.completionBlocker(completeHelp(completeHelp(first, "urn:inv:ha"), "urn:inv:hb")), undefined);
  assert.equal(kernel.candidates(nested).some((item) => item.edge === "urn:t:a-next"), false, "a suspended source offers no movement");
});

test("a departure that would leave another branch's suspended source is unsupported; one that does not is supported", () => {
  const { model, kernel, take } = branches;
  const during = bothInvoked();
  for (const [own, other] of [["ha", "hb"], ["hb", "ha"]]) {
    const away = kernel.candidates(during).find((item) => item.edge === "urn:out:away" && item.source === helpOf(during, `urn:inv:${own}`).id)!;
    assert.match(away.reason!, new RegExp(`^leaving suspended source o\\d+ while invocation urn:inv:${other} \\(o\\d+\\) is active is not supported$`));
    assert.equal(kernel.denialFor(during, away)?.kind, "unsupported");
    assert.equal(kernel.permittedMoves(during).some((item) => item.edge === "urn:out:away"), false);
    assert.throws(() => kernel.apply(during, away), /urn:out:away is not supported: leaving suspended source/);
  }
  const single = take(kernel.open(rooted), "urn:inv:ha");
  departsWhole(model, kernel, single, "urn:out:away", ["urn:j:away urn:s:away active root"]);
  departsWhole(model, kernel, completeHelp(during, "urn:inv:hb"), "urn:out:away", ["urn:j:away urn:s:away active root"]);
});

test("independent branches commute: their movements do not conflict, a whole-root departure conflicts with what it leaves", () => {
  const { kernel } = branches;
  const during = bothInvoked();
  const footprint = (edge: string, source: string) =>
    kernel.footprint(during, kernel.candidates(during).find((item) => item.edge === edge && item.source === source)!);
  const [ha, hb] = ["urn:inv:ha", "urn:inv:hb"].map((invocation) => helpOf(during, invocation).id);
  const step = (id: string) => footprint("urn:t:help-step", id);
  assert.equal(conflicts(step(ha), step(hb)), false);
  assert.equal(conflicts(step(ha), footprint("urn:t:c-step", occurrenceOf(during, "urn:j:c").id)), false);
  assert.equal(conflicts(footprint("urn:out:away", ha), footprint("urn:t:c-step", occurrenceOf(during, "urn:j:c").id)), true);
});

test("integrity verification rejects a completion that ends, alters or strands the other invocation", () => {
  const { model, kernel } = branches;
  const during = bothInvoked();
  const before = takeBy(during, helpOf(during, "urn:inv:ha"), "urn:t:help-step");
  const candidate = kernel.permittedMoves(before).find((item) => item.edge === "urn:t:help-close")!;
  const after = kernel.apply(before, candidate);
  const situation = { model: model.graph, before, candidate };
  assert.equal(verified(situation, after), after);
  assert.deepEqual(resolveMove(model, candidate, before, after).invocationReturn,
    { edge: "urn:inv:ha", source: occurrenceOf(before, "urn:j:a").vertexOccurrence, exit: "urn:x:help" }, "return evidence is of this invocation only");

  const other = helpOf(before, "urn:inv:hb");
  const source = occurrenceOf(before, "urn:j:b");
  const reassigned = { ...other, invokedFrom: { ...other.invokedFrom!, source: occurrenceOf(before, "urn:j:a").id } };
  const scope = occurrenceOf(before, "urn:j:root").vertexOccurrence;
  rejected(situation, removeJourney(after, other.id), /would end invocation urn:inv:hb/);
  rejected(situation, { ...after, journeys: new Map(after.journeys).set(other.id, reassigned) }, /would alter invocation urn:inv:hb/);
  rejected(situation, replaceVertex(model.graph, after, source.id, { vertex: "urn:s:b2" }), /would leave or replace the retained source o\d+ of invocation urn:inv:hb/);
  rejected(situation, removeJourney(after, source.id), /would leave or replace the retained source o\d+ of invocation urn:inv:hb/);
  rejected(situation, { ...after, composites: new Map([...after.composites].filter(([id]) => id !== scope)) },
    /would leave a CompositeState retained by invocation urn:inv:h[ab] \(o\d+\) without a departure from it$/);
});

test("the default Scenario walk schedules and completes independent invocations when each branch is unambiguous", async () => {
  const document = await readFixture(new URL("./fixtures/ed/executable/account-notifications.yamlld", import.meta.url)) as { nodes: Json[] };
  find(document, "urn:journey:notifications").transitions = [];
  document.nodes = document.nodes.filter((node) => !["urn:material:read", "urn:material:dismiss"].some((prefix) => String(node.id).startsWith(prefix)));
  const plan = await compileUjgJourneyPlan(document as unknown as UjgDocument, { journeyId: "urn:scenario:close" });
  assert.deepEqual(plan.operations.filter((operation) => operation.kind !== "state").map((operation) => operation.source!.references!.graphNodeId),
    ["urn:inv:settings", "urn:t:close", "urn:inv:preferences", "urn:t:save"]);
});

test("cancelling one invocation leaves an unaffected independent invocation in a separate retained root scope intact", () => {
  const { model, kernel } = branches;
  const withOther = activateRoot(model.graph, branches.take(kernel.open(rooted), "urn:inv:ha"), "urn:e:other").configuration;
  const both = takeBy(withOther, occurrenceOf(withOther, "urn:j:other"), "urn:inv:other-inner");
  const departed = takeBy(both, helpOf(both, "urn:inv:ha"), "urn:out:away");
  assert.deepEqual(shape(departed), [
    "urn:j:away urn:s:away active root",
    "urn:j:inner urn:s:inner active root by urn:inv:other-inner",
    "urn:j:other urn:s:other active root"
  ]);
  assert.deepEqual(departed.journeys.get(occurrenceOf(both, "urn:j:other").id), occurrenceOf(both, "urn:j:other"));
  assert.deepEqual(departed.journeys.get(occurrenceOf(both, "urn:j:inner").id), occurrenceOf(both, "urn:j:inner"));
  const completed = takeBy(departed, occurrenceOf(departed, "urn:j:inner"), "urn:t:inner-close");
  assert.deepEqual(shape(completed), ["urn:j:away urn:s:away active root", "urn:j:other urn:s:other active root"]);
  assert.equal(kernel.completionBlocker(completed), undefined);
});

/** Whether `candidate` originates inside an invocation, or within a CompositeState an invocation retains. */
function insideAnInvocation(configuration: Configuration, source: string): boolean {
  const invokedScopes = [...configuration.journeys.values()].filter((item) => item.invokedFrom).flatMap((item) => {
    const origin = invokingSource(configuration, item)!;
    return [item.id, ...[...scopesOf(configuration, origin.id)].filter((id) => id !== undefined && configuration.composites.has(id))];
  });
  const scopes = scopesOf(configuration, source);
  return !invokedScopes.length || invokedScopes.some((id) => scopes.has(id));
}

test("whatever the binding permits during an invocation lies in an invoked Journey or a retained CompositeState", () => {
  const explorations: ReadonlyArray<readonly [SemanticKernel, readonly OpenRef[]]> = [
    [invocation.kernel, ["urn:e:body-with-local", "urn:e:body-wizard-summary", "urn:e:body-nested-inv"].map((body) => page(body))],
    [nested.kernel, [{ entry: "urn:e:account" }, { entry: "urn:e:framed" }]],
    [cancellation.kernel, [{ entry: "urn:e:signed-in" }, { entry: "urn:s:dock" }]],
    [layered.kernel, [layeredStart]],
    [branches.kernel, [rooted]]
  ];
  let checked = 0;
  for (const [kernel, opens] of explorations) {
    for (const { before, candidate } of movements(kernel, opens, 5)) {
      assert.ok(insideAnInvocation(before, candidate.source), `${candidate.edge} at ${candidate.source}`);
      checked++;
    }
  }
  assert.ok(checked > 100, `expected a broad exploration, checked ${checked}`);
});
