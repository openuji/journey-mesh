// Local invocation constraints: an invocation holds its suspended source and the CompositeStates around it, and nothing
// else. Available siblings move, a sibling's exit defers the continuation of a retained CompositeState until the
// invocation completes, and a cancellation discards it.
import assert from "node:assert/strict";
import test from "node:test";

import { compileUjgJourneyPlan, loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "../src/index.js";
import { buildUjgModel } from "../src/model/build.js";
import { occurrenceOnce } from "../src/planner/resolvers/scenario/progression.js";
import { walk, type WalkPolicies } from "../src/planner/resolvers/scenario/resolve.js";
import { roundRobin } from "../src/planner/resolvers/scenario/scheduling.js";
import { invokingSource, scopesOf, type Configuration } from "../src/semantics/configuration.js";
import { conflicts } from "../src/semantics/footprint.js";
import { createKernel, type OpenRef, type SemanticKernel } from "../src/semantics/kernel.js";
import { removeJourney, replaceVertex } from "../src/semantics/scope.js";
import { composites, driving, movements, occurrenceOf, rejected, shape, verified } from "./support/configurations.js";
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

test("an invocation is started only along the active chain; a sibling's own InvokingTransition is deferred", async () => {
  const document = await readFixture(semantics("nested-invocation"));
  const status = find(document, "urn:s:status");
  status.toEntryTransitions = [...status.toEntryTransitions as unknown[], entering("InvokingTransition", "urn:inv:status-ask", "urn:e:ask")];
  const { kernel, reach, take } = await kernelOf(document as unknown as UjgDocument);
  const framed: OpenRef = { entry: "urn:e:framed" };
  assert.equal(kernel.candidates(kernel.open(framed)).find((item) => item.edge === "urn:inv:status-ask")!.supported, true);

  const during = reach(framed, "urn:inv:settings");
  const independent = kernel.candidates(during).find((item) => item.edge === "urn:inv:status-ask")!;
  assert.match(independent.reason!, /^invoking independently of invocation urn:inv:settings \(o\d+\) is not supported$/);
  assert.equal(denial(kernel, during, "urn:inv:status-ask"), "unsupported");
  assert.throws(() => kernel.apply(during, independent), /urn:inv:status-ask is not supported: invoking independently of/);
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
  const plan = await compileUjgJourneyPlan(new URL("./fixtures/ed/executable/account-notifications.yamlld", import.meta.url), { journeyId: "urn:scenario:close" });
  assert.deepEqual(plan.operations.filter((operation) => operation.kind !== "state").map((operation) => operation.source!.references!.graphNodeId),
    ["urn:inv:settings", "urn:t:close", "urn:t:read", "urn:t:clear", "urn:t:all-clear"]);
});

test("integrity verification rejects a sibling movement that ends the invocation, replaces its source or leaves its retained scope", () => {
  const { model, kernel, reach, permitted } = invocation;
  const before = reach(page("urn:e:body", "urn:e:footer-active"), "urn:inv:share");
  const candidate = permitted(before, "urn:t:footer-step");
  const after = kernel.apply(before, candidate);
  const situation = { model, before, candidate };
  assert.equal(verified(situation, after), after);
  const scope = occurrenceOf(before, "urn:j:site").vertexOccurrence;
  const withoutScope = { ...after, composites: new Map([...after.composites].filter(([id]) => id !== scope)) };

  rejected(situation, removeJourney(after, occurrenceOf(before, "urn:j:dialog").id), /would end invocation urn:inv:share/);
  rejected(situation, replaceVertex(model, after, occurrenceOf(before, "urn:j:body").id, { vertex: "urn:s:home" }), /would leave or replace the retained source/);
  rejected(situation, withoutScope, /would leave a CompositeState retained by invocation urn:inv:share \(o\d+\) without a departure from it$/);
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
    [layered.kernel, [layeredStart]]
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
