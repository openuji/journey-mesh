import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import type { JourneyPlan, JourneyPlanOperation } from "@journey-mesh/execution-model";
import { compileUjgJourneyPlan, loadUjgDocumentGraph, resolveUjgJourneyPath, UjgCompileError, type CompileUjgJourneyPlanOptions, type UjgDocument } from "@journey-mesh/model-ujg";
import { assignmentFor, type CheckProvider, type PathProposal, type ResolvedPathMove, type Resolver } from "@journey-mesh/model-ujg/extension";

import { buildUjgModel } from "../../model-ujg/src/versions/ed/build.js";
import { observableLeaves } from "../../model-ujg/src/graph/invocation.js";
import { createKernel } from "../../model-ujg/src/planner/kernel.js";
import { observable, withActor, type JsonDocument } from "../../model-ujg/test/support/observable.js";
import { readUjgText } from "../../model-ujg/src/text.js";
import { followEdges, type PathAction } from "../../model-ujg/test/support/resolvers.js";
import { focusRestoreCheckKind } from "../src/index.js";
import { focusInvocationsResolver, focusRestoreCheckProvider } from "../src/extension.js";

type Json = Record<string, unknown>;
type Document = Json & { nodes: Json[] };

const executable = new URL("../../model-ujg/test/fixtures/ed/executable/", import.meta.url);
const dialogsUrl = new URL("dialogs.yamlld", executable);
const guardedUrl = new URL("guarded-dialog.yamlld", executable);
const dialogsText = await readFile(dialogsUrl, "utf8");

const compile = (source: URL | UjgDocument, options: CompileUjgJourneyPlanOptions = {}) => compileUjgJourneyPlan(source, {
  resolver: { use: "focus/invocations" }, resolvers: { "focus/invocations": focusInvocationsResolver }, journeyId: "urn:journey:app", ...options
});
const rejects = (promise: Promise<unknown>, message: RegExp) =>
  assert.rejects(promise, (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && message.test(error.message));
const refs = (operation: JourneyPlanOperation) => operation.source!.references!;

function byProposal(plan: JourneyPlan): ReadonlyMap<string, readonly JourneyPlanOperation[]> {
  const groups = new Map<string, JourneyPlanOperation[]>();
  for (const operation of plan.operations) {
    const name = refs(operation).proposal as string;
    groups.set(name, [...(groups.get(name) ?? []), operation]);
  }
  return groups;
}

const transitions = (operations: readonly JourneyPlanOperation[]) =>
  operations.flatMap((operation) => (operation.kind === "transition" ? [operation.transition.id] : []));

/** Replay's own reading of every move, recorded by a check provider that declares nothing. */
async function replayedMoves(source: URL | UjgDocument, options: CompileUjgJourneyPlanOptions = {}): Promise<readonly ResolvedPathMove[]> {
  const moves: ResolvedPathMove[] = [];
  const capture: CheckProvider = { checks(path) { moves.push(...path.moves); return []; } };
  await resolveUjgJourneyPath(source, {
    resolver: { use: "focus/invocations" }, resolvers: { "focus/invocations": focusInvocationsResolver }, journeyId: "urn:journey:app",
    ...options, checks: ["capture"], checkProviders: { capture }
  });
  return moves;
}

function find(value: unknown, id: string): Json | undefined {
  if (Array.isArray(value)) return value.map((item) => find(item, id)).find(Boolean);
  if (!value || typeof value !== "object") return undefined;
  const node = value as Json;
  return node.id === id ? node : Object.values(node).map((item) => find(item, id)).find(Boolean);
}

/** A fresh copy of dialogs.yamlld with one edit applied. */
function dialogsWith(edit: (document: Document, node: (id: string) => Json) => void): UjgDocument {
  const document = readUjgText(dialogsText, dialogsUrl) as Document;
  edit(document, (id) => find(document, id)!);
  return document as unknown as UjgDocument;
}

const dialogsProposals = [
  "urn:inv:settings -> urn:t:settings-done",
  "urn:inv:share -> urn:t:share-close",
  "urn:inv:share -> urn:t:share-discard",
  "urn:inv:share -> urn:t:share-save"
];

test("focus/invocations proposes one shortest witness per invocation return in the selected Journey's scope", async () => {
  const plan = await compile(dialogsUrl);
  assert.deepEqual(plan.source!.references!.proposals, dialogsProposals);
  const groups = byProposal(plan);
  assert.deepEqual([...groups.keys()], dialogsProposals);
  assert.deepEqual([...groups.values()].map(transitions), [
    ["urn:t:open-details", "urn:inv:settings", "urn:t:settings-done"],
    ["urn:inv:share", "urn:t:share-close"],
    ["urn:inv:share", "urn:t:share-advanced", "urn:t:share-discard"],
    ["urn:inv:share", "urn:t:share-save"]
  ]);
  for (const operations of groups.values()) {
    assert.equal(operations[0]!.opensEntry, true);
    assert.ok(operations.slice(1).every((operation) => operation.opensEntry === false));
  }
  assert.ok(plan.operations.every((operation) => refs(operation).resolver === "focus/invocations"));
  assert.ok(plan.operations.every((operation) => JSON.stringify(refs(operation).resolverPolicies) === JSON.stringify(["witness=shortest"])));
});

test("replay reads each proposal's last move as the return of its own invocation to the stay that invoked it", async () => {
  const moves = await replayedMoves(dialogsUrl);
  for (const name of dialogsProposals) {
    const [invocation, exitEdge] = name.split(" -> ");
    const own = moves.filter((move) => move.proposal === name);
    const last = own.at(-1)!;
    assert.equal(last.edge, exitEdge);
    assert.equal(last.invocationReturn?.edge, invocation);
    assert.equal(last.invocationReturn!.source, own.find((move) => move.edge === invocation)!.sourceVertex);
    assert.ok(own.slice(0, -1).every((move) => move.invocationReturn === undefined));
  }
  const toDone = dialogsProposals.filter((name) => moves.some((move) => move.proposal === name && move.invocationReturn?.exit === "urn:exit:share-done"));
  assert.deepEqual(toDone, ["urn:inv:share -> urn:t:share-discard", "urn:inv:share -> urn:t:share-save"]);
});

test("with focus/restore each proposal gets one check on its own invocation, after its return; without it the operations are the same", async () => {
  const checked = await compile(dialogsUrl, { checks: ["focus/restore"], checkProviders: { "focus/restore": focusRestoreCheckProvider } });
  const plain = await compile(dialogsUrl);
  assert.equal("checks" in plain, false);
  assert.deepEqual(checked.operations, plain.operations);
  const groups = [...byProposal(checked).entries()];
  assert.equal(checked.checks?.length, groups.length);
  checked.checks!.forEach((check, index) => {
    const [name, operations] = groups[index]!;
    const invocation = name.split(" -> ")[0];
    assert.equal(check.kind, focusRestoreCheckKind);
    assert.equal(check.target, operations.find((operation) => operation.kind === "transition" && operation.transition.id === invocation)!.id);
    assert.equal(check.at, operations.at(-1)!.id);
    assert.equal(operations.at(-1)!.kind, "state");
  });
});

test("the Scenario resolver leaves the Page branch unresolved; focus/invocations finds Settings behind Details", async () => {
  await rejects(compileUjgJourneyPlan(dialogsUrl), /Ambiguous selection in urn:step:app: urn:inv:share, urn:t:open-details/);
  const settings = byProposal(await compile(dialogsUrl)).get("urn:inv:settings -> urn:t:settings-done")!;
  assert.deepEqual(transitions(settings).slice(0, 2), ["urn:t:open-details", "urn:inv:settings"]);
});

test("guarded return alternatives are separate proposals carrying their guard, with no Scenario eligibility", async () => {
  const plan = await compile(guardedUrl);
  assert.deepEqual(plan.source!.references!.proposals, ["urn:inv:settings -> urn:t:settings-apply", "urn:inv:settings -> urn:t:settings-reject"]);
  const guarded = plan.operations.filter((operation) => refs(operation).guardCondition !== undefined);
  assert.deepEqual(guarded.map((operation) => [refs(operation).graphNodeId, refs(operation).guardCondition]), [
    ["urn:t:settings-apply", "urn:condition:valid"],
    ["urn:t:settings-reject", "urn:condition:invalid"]
  ]);
  for (const key of ["eligibilityBasis", "conditionPremises", "scenarioId", "stepId"]) {
    assert.ok(plan.operations.every((operation) => !(key in refs(operation))), key);
  }
});

test("the opening assignment over every opened Journey equals replay's, over the observable leaves", async () => {
  const openings = [["dialogs", "urn:entry:app"], ["guarded-dialog", "urn:entry:app"], ["dialog", "urn:entry:app"], ["header", "urn:entry:page"], ["website", "urn:entry:website"]];
  for (const [fixture, entry] of openings) {
    const model = buildUjgModel(await loadUjgDocumentGraph(new URL(`${fixture}.yamlld`, executable)));
    const opened = createKernel(model).open({ entry: entry! });
    const leaves = observableLeaves(opened).map((item) => item.id);
    assert.ok(leaves.length < opened.journeys.size, fixture);
    assert.deepEqual(assignmentFor(model, opened, [...opened.journeys.keys()], entry), assignmentFor(model, opened, leaves, entry), fixture);
  }
});

test("focus/invocations fails closed outside its coverage contract", async () => {
  await rejects(compile(new URL("website.yamlld", executable), { journeyId: "urn:journey:website" }),
    /^unsupported-feature: Resolver invocations: urn:journey:website offers no InvokingTransition; there is no invocation return to cover$/);
  await rejects(compile(dialogsWith((document, node) => {
    const invocation = node("urn:inv:share");
    delete invocation.toEntry;
    invocation.entrySelector = "urn:sel:share";
    document.nodes.push({ id: "urn:sel:share", type: "EntrySelector", candidateJourneys: ["urn:journey:share"] });
  })), /EntrySelector destination.*structurally possible but unresolved$/);
  await rejects(compile(dialogsWith((_, node) => { node("urn:t:settings-done").to = "urn:state:settings"; })),
    /urn:inv:settings has no return target: no permitted destination has a Transition to one of its own JourneyExits$/);
  await rejects(compile(dialogsWith((_, node) => { delete node("urn:inv:settings").command; })),
    /urn:inv:settings at o\d+: an InvokingTransition without a Command is not supported$/);
  await rejects(compile(dialogsWith((_, node) => { node("urn:t:open-details").to = "urn:state:page"; })),
    /the return urn:inv:settings -> urn:t:settings-done has no supported structural witness from urn:entry:app$/);
  await rejects(compile(dialogsWith((document, node) => {
    (node("urn:journey:app").entries as Json[]).push({ type: "JourneyEntry", id: "urn:entry:app-again", state: "urn:state:app" });
    document.nodes.push({ id: "urn:entry:app-again-binding", type: "EntryBinding", entry: "urn:entry:app-again", bindingValue: "site.again" });
  })), /urn:journey:app needs exactly one JourneyEntry with an EntryBinding to open, and has 2$/);
  await rejects(compile(dialogsWith((document) => { document.nodes = document.nodes.filter((item) => item.type !== "EntryBinding"); })),
    /urn:journey:app needs exactly one JourneyEntry with an EntryBinding to open, and has 0$/);
  await rejects(compile(dialogsUrl, { journeyId: "urn:scenario:app" }), /select a Journey; urn:scenario:app is a Scenario$/);
  await rejects(compile(dialogsUrl, { journeyId: "urn:journey:none" }), /select a Journey; urn:journey:none is not a Journey$/);
  await rejects(compile(dialogsUrl, { journeyId: undefined }), /select the Journey whose invocation returns to cover$/);
});

test("an unrelated unsupported move and an invocation offered by two States change nothing", async () => {
  const outgoing = dialogsWith((_, node) => {
    (node("urn:state:page").toEntryTransitions as unknown[]).push({ type: "OutgoingTransition", id: "urn:out:leave", toEntry: "urn:entry:settings" });
  });
  const kernel = createKernel(buildUjgModel(await loadUjgDocumentGraph(outgoing)));
  assert.equal(kernel.candidates(kernel.open({ entry: "urn:entry:app" })).find((item) => item.edge === "urn:out:leave")?.supported, false);
  assert.deepEqual((await compile(outgoing)).source!.references!.proposals, dialogsProposals);

  const shared = dialogsWith((_, node) => { (node("urn:state:details").toEntryTransitions as unknown[]).push("urn:inv:share"); });
  const plan = await compile(shared);
  assert.deepEqual(plan.source!.references!.proposals, dialogsProposals);
  assert.deepEqual(transitions(byProposal(plan).get("urn:inv:share -> urn:t:share-close")!), ["urn:inv:share", "urn:t:share-close"]);
});

test("a return through an exit continuation is recorded on the continuation, never on the nested child's exit", async () => {
  const nested = dialogsWith((document, node) => {
    const settings = node("urn:journey:settings");
    settings.states = [{ type: "CompositeState", id: "urn:state:settings", label: "Settings dialog", subjourneys: ["urn:journey:settings-form"] }];
    settings.transitions = [{ type: "Transition", id: "urn:t:settings-done", from: "urn:state:settings", fromExit: "urn:exit:form-done", to: "urn:exit:settings-done" }];
    document.nodes = document.nodes.filter((item) => !String(item.id).startsWith("urn:material:settings-done"));
    node("urn:surface:settings").graphNode = "urn:state:settings-form";
    document.nodes.push({
      type: "Journey", id: "urn:journey:settings-form", label: "Settings form",
      entries: [{ type: "JourneyEntry", id: "urn:entry:settings-form", state: "urn:state:settings-form" }],
      states: [{ type: "State", id: "urn:state:settings-form", label: "Settings form" }],
      exits: [{ type: "JourneyExit", id: "urn:exit:form-done", label: "Form done" }],
      transitions: [{ type: "Transition", id: "urn:t:form-done", from: "urn:state:settings-form", to: "urn:exit:form-done", command: "urn:command:done" }]
    });
  });
  const moves = (await replayedMoves(nested)).filter((move) => move.proposal === "urn:inv:settings -> urn:t:settings-done");
  assert.deepEqual(moves.map((move) => [move.edge, move.invocationReturn?.edge]), [
    ["urn:t:open-details", undefined], ["urn:inv:settings", undefined], ["urn:t:form-done", undefined], ["urn:t:settings-done", "urn:inv:settings"]
  ]);
});

test("the one witness policy is accepted and any other is rejected", async () => {
  const shortest = await compile(dialogsUrl, { resolver: { use: "focus/invocations", policies: { witness: "shortest" } } });
  assert.deepEqual(shortest.operations, (await compile(dialogsUrl)).operations);
  await rejects(compile(dialogsUrl, { resolver: { use: "focus/invocations", policies: { witness: "longest" } } }), /its policies are witness=shortest; witness=longest is not supported$/);
  await rejects(compile(dialogsUrl, { resolver: { use: "focus/invocations", policies: { order: "edge" } } }), /its policies are witness=shortest; order=edge is not supported$/);
});

test("replay still validates every proposal: a removed invocation or a reopening during it is rejected", async () => {
  const tampered = (edit: (proposal: PathProposal) => PathProposal): Resolver => ({
    name: "tampered", resolve: (input) => focusInvocationsResolver.resolve(input).map(edit)
  });
  const compileTampered = (edit: (proposal: PathProposal) => PathProposal) =>
    compileUjgJourneyPlan(dialogsUrl, { resolver: { use: "tampered" }, resolvers: { tampered: tampered(edit) }, journeyId: "urn:journey:app" });
  await rejects(compileTampered((proposal) => ({ ...proposal, steps: proposal.steps.filter((step) => !("move" in step && step.move.edge.startsWith("urn:inv:"))) })),
    /^unsupported-feature: Resolver tampered proposal urn:inv:settings -> urn:t:settings-done: urn:t:settings-done at o\d+ is not a current supported candidate/);
  await rejects(compileTampered((proposal) => {
    const invoking = proposal.steps.findIndex((step) => "move" in step && step.move.edge.startsWith("urn:inv:"));
    return { ...proposal, steps: [...proposal.steps.slice(0, invoking + 1), proposal.steps[0]!, ...proposal.steps.slice(invoking + 1)] };
  }), /^unsupported-feature: Resolver tampered proposal urn:inv:settings -> urn:t:settings-done: opens urn:entry:app while invocation urn:inv:settings \(o\d+\) is active/);
});

test("focus/invocations targets only the selected Journey's invocations, not those a Journey it invokes makes", async () => {
  const invoke = (id: string, toEntry: string) => ({ id, type: "InvokingTransition", toEntry, command: "urn:c:go" });
  const journey = (id: string, entry: string, state: Json, exit?: string) => ({
    id, type: "Journey", entries: [{ id: entry, type: "JourneyEntry", state: state.id }], states: [state],
    ...(exit ? { exits: [{ id: `${id}:closed`, type: "JourneyExit" }], transitions: [{ id: exit, type: "Transition", from: state.id, to: `${id}:closed`, command: "urn:c:go" }] } : {})
  });
  const document = withActor(observable({
    "@context": ["core", "graph", "entry-binding"].map((module) => `https://ujg.specs.openuji.org/ed/ns/${module}.context.jsonld`),
    id: "urn:nested-coverage", type: "UJGDocument",
    nodes: [
      journey("urn:journey:app", "urn:entry:app", { id: "urn:s:app", type: "State", toEntryTransitions: [invoke("urn:inv:dialog", "urn:entry:dialog")] }),
      journey("urn:journey:dialog", "urn:entry:dialog", { id: "urn:s:dialog", type: "State", toEntryTransitions: [invoke("urn:inv:confirm", "urn:entry:confirm")] }, "urn:t:dialog-done"),
      journey("urn:journey:confirm", "urn:entry:confirm", { id: "urn:s:confirm", type: "State" }, "urn:t:confirm-done"),
      { id: "urn:c:go", type: "Command" },
      { id: "urn:binding:app", type: "EntryBinding", entry: "urn:entry:app", bindingValue: "app" }
    ]
  } as unknown as JsonDocument), "urn:journey:app") as unknown as UjgDocument;
  const plan = await compile(document);
  assert.deepEqual(plan.source!.references!.proposals, ["urn:inv:dialog -> urn:t:dialog-done"]);
  assert.deepEqual(transitions(plan.operations), ["urn:inv:dialog", "urn:t:dialog-done"]);
});

test("a return declares a check unless the very stay it resumed is gone once the configuration settles", async () => {
  const open = { entry: "urn:entry:application", session: { personaId: "urn:persona:member", touchpointId: "urn:touchpoint:web" } };
  const exiting = ["urn:inv:settings", "urn:t:read", "urn:t:clear", "urn:t:close", "urn:t:all-clear"];
  const url = new URL("account-notifications.yamlld", executable);
  const text = await readFile(url, "utf8");
  /** account-notifications.yamlld with the released continuation leading to `to`, which the App Journey may need to declare. */
  const continuingTo = (to: string): UjgDocument => {
    const document = readUjgText(text, url) as Document;
    find(document, "urn:t:all-clear")!.to = to;
    find(document, "urn:journey:app")!.exits = [{ type: "JourneyExit", id: "urn:exit:done", label: "Done" }];
    return document as unknown as UjgDocument;
  };
  const sourceCurrent = async (source: URL | UjgDocument, edges: readonly PathAction[]) =>
    (await replayedMoves(source, followEdges(open, edges))).flatMap((move) => move.invocationReturn ? [move.invocationReturn.sourceCurrent] : []);
  const checks = async (source: URL | UjgDocument, edges: readonly PathAction[]) => {
    const plan = await compile(source, { ...followEdges(open, edges), checks: ["focus"], checkProviders: { focus: focusRestoreCheckProvider } });
    return plan.checks?.map((check) => check.label) ?? [];
  };

  const returning = ["urn:inv:settings", "urn:t:read", "urn:t:close"];
  assert.deepEqual([await sourceCurrent(url, returning), await checks(url, returning)], [[true], ["Focus returns after Close settings to Open settings"]]);
  assert.deepEqual([await sourceCurrent(url, exiting), await checks(url, exiting)], [[false], []]);

  // Re-entering the Application makes the Account State current again, in a new stay: the resumed one is still gone.
  const reentered = continuingTo("urn:state:application");
  assert.deepEqual([await sourceCurrent(reentered, exiting), await checks(reentered, exiting)], [[false], []]);
  // The graph says so by itself: neither State of the re-entered composite is observed for it.
  const plan = await compile(reentered, followEdges(open, exiting));
  assert.equal(plan.operations.at(-1)!.source!.references!.graphNodeId, "urn:t:all-clear");
  assert.deepEqual((plan.source!.references!.unobserved as readonly string[]).map((entry) => entry.replace(/ \(o\d+\).*$/, "")),
    ["urn:journey:account at urn:state:account", "urn:journey:notifications at urn:state:inbox"]);
  const observed = [...exiting, { observe: "urn:state:account" }];
  assert.deepEqual([await sourceCurrent(reentered, observed), await checks(reentered, observed)], [[false], []]);

  // Ending the App Journey leaves nothing to observe, so no checkpoint establishes either answer: the check fails closed.
  const ended = continuingTo("urn:exit:done");
  assert.deepEqual(await sourceCurrent(ended, exiting), [undefined]);
  await rejects(checks(ended, exiting), /urn:t:close\) has no following state checkpoint/);
});

test("independent invocations pair each return with the invoking move of its own source, whatever the order", async () => {
  const open = { entry: "urn:entry:application", session: { personaId: "urn:persona:member", touchpointId: "urn:touchpoint:web" } };
  const url = new URL("account-notifications.yamlld", executable);
  const labels = { "urn:inv:settings": "Focus returns after Close settings to Open settings", "urn:inv:preferences": "Focus returns after Save preferences to Open preferences" };
  const orders = [
    ["urn:inv:settings", "urn:inv:preferences", "urn:t:close", "urn:t:save"],
    ["urn:inv:settings", "urn:inv:preferences", "urn:t:save", "urn:t:close"],
    ["urn:inv:preferences", "urn:inv:settings", "urn:t:close", "urn:t:save"],
    ["urn:inv:preferences", "urn:inv:settings", "urn:t:save", "urn:t:close"]
  ] as const;
  for (const edges of orders) {
    const plan = await compile(url, { ...followEdges(open, edges), checks: ["focus"], checkProviders: { focus: focusRestoreCheckProvider } });
    const operation = (id: string) => plan.operations.find((item) => item.kind === "transition" && item.transition.id === id)!.id;
    const returned = edges.slice(2).map((edge) => (edge === "urn:t:close" ? "urn:inv:settings" : "urn:inv:preferences") as keyof typeof labels);
    assert.deepEqual(plan.checks?.map((check) => [check.label, check.target]), returned.map((invocation) => [labels[invocation], operation(invocation)]), edges.join(" "));
  }
});
