// OutgoingTransition: a Command-backed navigation through a fixed JourneyEntry leaves the whole enclosing root
// scope of its source and enters the destination as a fresh root Journey occurrence (a binding restriction), cancels
// an invocation it is taken inside of, and lowers through the shared entry-transition instruction. Every variant is one
// edit of a real fixture: `outgoing-navigation.yamlld` or `invocation.yamlld`.
import assert from "node:assert/strict";
import test from "node:test";

import type { JourneyPlan, TransitionPlanOperation } from "@journey-mesh/execution-model";

import { candidateRef, type ProposedStep } from "../src/extension.js";
import { type Configuration, withJourney } from "../src/graph/configuration.js";
import { observableLeaves, verifyInvocations } from "../src/graph/invocation.js";
import { movementOf } from "../src/graph/movement.js";
import { activateRoot, removeJourney } from "../src/graph/scope.js";
import { evaluateEligibility } from "../src/modules/condition.js";
import { type Candidate, createKernel, type SemanticKernel } from "../src/planner/kernel.js";
import { checkpoint } from "../src/planner/walk.js";
import { compileUjgJourneyPlan, loadUjgDocumentGraph, UjgCompileError, type CompileUjgJourneyPlanOptions, type UjgDocument } from "../src/index.js";
import { buildUjgModel } from "../src/versions/ed/build.js";
import { applied } from "./support/experience.js";
import { edContext, find } from "./ed-fixtures.js";
import { footprintOn } from "./support/configurations.js";
import { readFixture, tester, withActor, type JsonDocument } from "./support/observable.js";
import { followEdges } from "./support/resolvers.js";

type Json = Record<string, unknown>;

const navigationUrl = new URL("./fixtures/ed/executable/outgoing-navigation.yamlld", import.meta.url);
const invocationUrl = new URL("./fixtures/ed/semantics/invocation.yamlld", import.meta.url);
const shopper = Object.freeze({ personaId: "urn:persona:shopper", touchpointId: "urn:touchpoint:web" });

const unsupported = (message: RegExp) => (error: unknown) =>
  error instanceof UjgCompileError && error.code === "unsupported-feature" && message.test(error.message);

async function edited(url: URL, change: (document: JsonDocument) => void = () => {}): Promise<JsonDocument> {
  const document = await readFixture(url);
  change(document);
  return document;
}

async function kernelOf(document: JsonDocument) {
  const model = buildUjgModel(await loadUjgDocumentGraph(structuredClone(document) as unknown as UjgDocument));
  return { model, kernel: createKernel(model) };
}

const compile = (document: JsonDocument, options: CompileUjgJourneyPlanOptions) => compileUjgJourneyPlan(structuredClone(document) as unknown as UjgDocument, options);
const outgoing = (id: string, toEntry: string, command = "urn:command:checkout"): Json => ({ type: "OutgoingTransition", id, toEntry, command });
function offer(document: JsonDocument, state: string, ...edges: Json[]): void {
  const node = find(document, state);
  node.toEntryTransitions = [...((node.toEntryTransitions as unknown[] | undefined) ?? []), ...edges];
}
function offered(kernel: SemanticKernel, configuration: Configuration, edge: string): Candidate {
  const candidate = kernel.candidates(configuration).find((item) => item.edge === edge);
  assert.ok(candidate, `expected candidate ${edge}`);
  return candidate;
}
const take = (kernel: SemanticKernel, configuration: Configuration, edge: string) => kernel.apply(configuration, offered(kernel, configuration, edge));
const occurrenceOf = (configuration: Configuration, journey: string) => [...configuration.journeys.values()].find((item) => item.journey === journey)!;
/** Each Journey occurrence as Journey, current vertex, status and whether it is a root occurrence. */
const shape = (configuration: Configuration) => [...configuration.journeys.values()]
  .map((item) => `${item.journey} ${item.vertex} ${item.status}${item.parentScope === undefined ? " root" : ""}`).sort();
const reused = (before: Configuration, after: Configuration) => [...after.journeys.keys()].filter((id) => before.journeys.has(id));
const movement = (plan: JourneyPlan, edge: string) =>
  plan.operations.find((operation): operation is TransitionPlanOperation => operation.kind === "transition" && operation.transition.id === edge)!;

/**
 * The navigation fixture plus a Header beside the catalog pages in an unowned root Frame, an unrelated Chat Journey,
 * and the outgoing variants the support matrix names, each offered at the Catalog page.
 */
const extended = (change: (document: JsonDocument) => void = () => {}) => edited(navigationUrl, (document) => {
  document.nodes.push(
    { type: "Journey", id: "urn:journey:header", entries: [{ type: "JourneyEntry", id: "urn:entry:header", state: "urn:state:header" }], states: [{ type: "State", id: "urn:state:header", label: "Header" }] },
    { type: "Journey", id: "urn:journey:chat", entries: [{ type: "JourneyEntry", id: "urn:entry:chat", state: "urn:state:chat" }], states: [{ type: "State", id: "urn:state:chat", label: "Chat", toEntryTransitions: [outgoing("urn:out:reload", "urn:entry:chat")] }] },
    { type: "CompositeState", id: "urn:state:frame", label: "Frame", subjourneys: ["urn:journey:catalog-pages", "urn:journey:header"] },
    { type: "EntrySelector", id: "urn:selector:checkout", candidateJourneys: ["urn:journey:checkout-app"] }
  );
  (find(document, "urn:touchpoint:web").journeys as string[]).push("urn:journey:catalog-pages", "urn:journey:header", "urn:journey:chat", "urn:journey:checkout-pages");
  offer(document, "urn:state:catalog-page",
    outgoing("urn:out:restart", "urn:entry:catalog"),
    outgoing("urn:out:sale", "urn:entry:sale-page"),
    outgoing("urn:out:header", "urn:entry:header"),
    outgoing("urn:out:checkout-page", "urn:entry:checkout-page"),
    { type: "OutgoingTransition", id: "urn:out:select", entrySelector: "urn:selector:checkout", command: "urn:command:checkout" },
    { type: "OutgoingTransition", id: "urn:out:quiet", toEntry: "urn:entry:checkout" });
  change(document);
});

test("an OutgoingTransition leaves its whole root Journey and enters the destination entry as a fresh root occurrence", async () => {
  const { model, kernel } = await kernelOf(await extended());
  const start = kernel.open({ entry: "urn:entry:catalog" });
  const checkout = offered(kernel, start, "urn:out:checkout");
  assert.deepEqual([checkout.rule, checkout.supported, checkout.target, checkout.toEntry], ["entry-transition", true, "urn:state:checkout", "urn:entry:checkout"]);
  assert.deepEqual([...footprintOn(model, start, checkout).writes].sort(), [...start.journeys.keys()].sort());

  // CompositeState destination: the catalog root and its child go; the checkout root opens with its child.
  const after = kernel.apply(start, checkout);
  assert.deepEqual(shape(after), ["urn:journey:checkout-app urn:state:checkout active root", "urn:journey:checkout-pages urn:state:checkout-page active"]);
  assert.deepEqual(reused(start, after), []);
  assert.deepEqual([...after.composites.values()].map((item) => item.composite), ["urn:state:checkout"]);

  // State destination: the entry's own Journey becomes the root occurrence.
  assert.deepEqual(shape(take(kernel, start, "urn:out:checkout-page")), ["urn:journey:checkout-pages urn:state:checkout-page active root"]);

  // An unrelated root occurrence stays exactly as it was.
  const withChat = activateRoot(model.graph, start, "urn:entry:chat");
  const chat = withChat.configuration.journeys.get(withChat.occurrence)!;
  const kept = take(kernel, withChat.configuration, "urn:out:checkout");
  assert.deepEqual(kept.journeys.get(chat.id), chat);
  assert.deepEqual(shape(kept), [...shape(after), "urn:journey:chat urn:state:chat active root"].sort());
});

test("re-entry is explicit: the departed root Journey and the same State start again with fresh identities", async () => {
  const { kernel } = await kernelOf(await extended());
  const start = kernel.open({ entry: "urn:entry:catalog" });
  const restarted = take(kernel, start, "urn:out:restart");
  assert.deepEqual(shape(restarted), shape(start));
  assert.deepEqual(reused(start, restarted), []);

  const chat = kernel.open({ entry: "urn:entry:chat" });
  const reloaded = take(kernel, chat, "urn:out:reload");
  assert.deepEqual(shape(reloaded), ["urn:journey:chat urn:state:chat active root"]);
  assert.deepEqual(reused(chat, reloaded), []);
  const point = checkpoint(reloaded, 1, observableLeaves(reloaded), chat);
  assert.deepEqual(point.observations.map((item) => [item.vertex, item.continuity]), [["urn:state:chat", "entered"]]);
});

test("leaving an unowned root CompositeState leaves every child, and the experience records the sibling work as scopeLeft", async () => {
  const document = await extended((document) => {
    find(document, "urn:journey:header").transitions = [{ type: "Transition", id: "urn:t:menu", from: "urn:state:header", to: "urn:state:header", command: "urn:command:checkout" }];
  });
  const { model, kernel } = await kernelOf(document);
  const frame = kernel.open({ entry: "urn:state:frame" });
  const checkout = offered(kernel, frame, "urn:out:checkout");
  assert.equal(checkout.supported, true);
  assert.deepEqual([...footprintOn(model, frame, checkout).writes].sort(), [...frame.journeys.keys()].sort());
  const after = kernel.apply(frame, checkout);
  assert.deepEqual(shape(after), ["urn:journey:checkout-app urn:state:checkout active root", "urn:journey:checkout-pages urn:state:checkout-page active"]);
  assert.deepEqual([...after.composites.values()].map((item) => item.composite), ["urn:state:checkout"]);

  const header = occurrenceOf(frame, "urn:journey:header").id;
  const steps: ProposedStep[] = [{ open: { entry: "urn:state:frame", session: shopper } }, { move: candidateRef(checkout), session: shopper }];
  assert.deepEqual(applied(model, { name: "probe" }, [{ name: "frame", steps }]).evidence.scopeLeft,
    [`frame: urn:t:menu at urn:journey:header (${header}) left by urn:out:checkout: its scope was left (available)`]);
});

test("OutgoingTransitions distinguish execution gaps from structural refusals in planning and resolution", async () => {
  const { model, kernel } = await kernelOf(await extended());
  const start = kernel.open({ entry: "urn:entry:catalog" });
  const frame = kernel.open({ entry: "urn:state:frame" });
  const twoRoots = activateRoot(model.graph, start, "urn:entry:checkout").configuration;
  const cases: ReadonlyArray<readonly [Configuration, string, RegExp]> = [
    [start, "urn:out:select", /^EntrySelector destination.*structurally possible but unresolved$/],
    [start, "urn:out:quiet", /^urn:out:quiet at o\d+: an OutgoingTransition without a Command is not supported$/],
    [start, "urn:out:sale", /^urn:out:sale at o\d+: urn:journey:catalog-pages already has occurrence o\d+; only a fresh root occurrence or re-entry of the departed root Journey is supported$/],
    [frame, "urn:out:sale", /^urn:out:sale at o\d+: urn:journey:catalog-pages already has occurrence o\d+;/],
    [frame, "urn:out:header", /^urn:out:header at o\d+: urn:journey:header already has occurrence o\d+;/],
    [twoRoots, "urn:out:checkout", /^urn:out:checkout at o\d+: urn:journey:checkout-app already has occurrence o\d+;/]
  ];
  for (const [configuration, edge, reason] of cases) {
    const candidate = offered(kernel, configuration, edge);
    assert.equal(candidate.supported, false, edge);
    assert.match(candidate.reason!, reason);
    if (candidate.resolvable) {
      assert.equal(kernel.denialFor(configuration, candidate), undefined);
      assert.ok(kernel.apply(configuration, candidate));
    } else {
      assert.equal(kernel.denialFor(configuration, candidate)?.kind, "unsupported", edge);
      assert.throws(() => kernel.apply(configuration, candidate), { message: new RegExp(`^Candidate ${edge} is not supported: `) });
    }
  }
  // In the unowned Frame, catalog-app has no occurrence, so the same edge opens it fresh instead of re-entering it.
  assert.equal(offered(kernel, frame, "urn:out:restart").supported, true);

  const quiet = offered(kernel, start, "urn:out:quiet");
  assert.throws(() => applied(model, { name: "probe" }, [{ name: "quiet", steps: [{ open: { entry: "urn:entry:catalog", session: shopper } }, { move: candidateRef(quiet), session: shopper }] }]), unsupported(/without a Command/));
});

test("a pending required exit continuation takes precedence over an OutgoingTransition", async () => {
  const { kernel } = await kernelOf(await extended((document) => {
    find(document, "urn:state:catalog").subjourneys = ["urn:journey:catalog-pages", "urn:journey:header"];
    Object.assign(find(document, "urn:journey:header"), {
      exits: [{ type: "JourneyExit", id: "urn:exit:header-closed" }],
      transitions: [{ type: "Transition", id: "urn:t:close-header", from: "urn:state:header", to: "urn:exit:header-closed", command: "urn:command:checkout" }]
    });
    Object.assign(find(document, "urn:journey:catalog-app"), {
      states: [...(find(document, "urn:journey:catalog-app").states as Json[]), { type: "State", id: "urn:state:catalog-done", label: "Done" }],
      transitions: [{ type: "Transition", id: "urn:t:after-header", from: "urn:state:catalog", fromExit: "urn:exit:header-closed", to: "urn:state:catalog-done" }]
    });
  }));
  const pending = take(kernel, kernel.open({ entry: "urn:entry:catalog" }), "urn:t:close-header");
  const checkout = offered(kernel, pending, "urn:out:checkout");
  assert.equal(checkout.supported, true);
  const denial = kernel.denialFor(pending, checkout);
  assert.equal(denial?.kind, "required");
  assert.deepEqual(kernel.permittedMoves(pending).map((item) => item.edge), ["urn:t:after-header"]);
});

test("a guarded OutgoingTransition is a Scenario branch beside a guarded Transition from the same State", async () => {
  const document = await edited(navigationUrl, (document) => {
    document["@context"].push(edContext("condition"));
    find(document, "urn:out:checkout").condition = "urn:condition:signed-out";
    Object.assign(find(document, "urn:journey:catalog-pages"), {
      states: [...(find(document, "urn:journey:catalog-pages").states as Json[]), { type: "State", id: "urn:state:paid", label: "Paid" }],
      transitions: [{ type: "Transition", id: "urn:t:pay", from: "urn:state:catalog-page", to: "urn:state:paid", command: "urn:command:checkout", condition: "urn:condition:signed-in" }]
    });
    document.nodes.push(
      { type: "Condition", id: "urn:condition:signed-in" }, { type: "Condition", id: "urn:condition:signed-out" },
      { type: "ConditionalTransitionSet", id: "urn:set:check-out", conditionTransitions: ["urn:t:pay", "urn:out:checkout"] }
    );
  });
  const { kernel } = await kernelOf(document);
  const permitted = kernel.permittedMoves(kernel.open({ entry: "urn:entry:catalog" }));
  const branch = (intended: string) => evaluateEligibility(permitted, { intended: [intended], assumptions: {} });
  assert.deepEqual(branch("urn:condition:signed-out").eligible.map((item) => item.candidate.edge), ["urn:out:checkout"]);
  assert.deepEqual(branch("urn:condition:signed-in").eligible.map((item) => item.candidate.edge), ["urn:t:pay"]);
  assert.deepEqual(branch("urn:condition:signed-in").excluded.map((item) => item.candidate.edge), ["urn:out:checkout"]);

  const plan = await compile(document, { journeyId: "urn:scenario:checkout", conditionAssumptions: { conditions: { "urn:condition:signed-out": true, "urn:condition:signed-in": false } } });
  assert.deepEqual(plan.operations.filter((operation) => operation.kind === "transition").map((operation) => operation.source!.references!.graphNodeId), ["urn:out:checkout"]);
  assert.equal(movement(plan, "urn:out:checkout").source!.references!.guardCondition, "urn:condition:signed-out");
  assert.match(String(plan.source!.references!.conditionExcluded), /urn:t:pay/);
});

test("the Scenario compiles one opening, the outgoing move with its source-specific materialization, Command and Effect, and the unopened destination", async () => {
  const navigation = await edited(navigationUrl, (document) => {
    document["@context"].push(edContext("effect"));
    document.nodes.push({ type: "Effect", id: "urn:effect:order-started", label: "Order started" });
    find(document, "urn:out:checkout").effect = "urn:effect:order-started";
  });
  const plan = await compile(navigation, { journeyId: "urn:scenario:checkout" });
  assert.deepEqual(plan.operations.map((operation) => [operation.kind, operation.source!.references!.graphNodeId, operation.opensEntry ?? false]), [
    ["state", "urn:state:catalog-page", true],
    ["transition", "urn:out:checkout", false],
    ["state", "urn:state:checkout-page", false]
  ]);
  const checkout = movement(plan, "urn:out:checkout");
  assert.deepEqual([checkout.from.id, checkout.to.id], ["urn:state:catalog-page", "urn:state:checkout"]);
  assert.equal(checkout.interaction.kind, "input");
  assert.deepEqual(checkout.interaction.kind === "input" && checkout.interaction.materializations.map((item) => item.id), ["urn:material:checkout"]);
  assert.ok(checkout.observation);
  assert.deepEqual(checkout.effects.map((effect) => effect.id), ["urn:effect:order-started"]);
  assert.deepEqual([plan.operations[0]!.entryOpening?.entry.id, plan.operations[0]!.entryOpening?.entryBinding.value], ["urn:entry:catalog", "site.catalog"]);
  assert.ok(plan.operations.slice(1).every((operation) => operation.entryOpening === undefined), "the bound checkout entry is never opened");

  // The same edge offered by the Sale page uses the Sale page's own materialization.
  const sale = await compile(navigation, followEdges({ entry: "urn:entry:catalog", select: { "urn:journey:catalog-pages": "urn:entry:sale-page" }, session: shopper }, ["urn:out:checkout"]));
  const fromSale = movement(sale, "urn:out:checkout");
  assert.equal(fromSale.from.id, "urn:state:sale-page");
  assert.deepEqual(fromSale.interaction.kind === "input" && fromSale.interaction.materializations.map((item) => item.id), ["urn:material:checkout-sale"]);
});

test("the destination must belong to the session: another Touchpoint or none is rejected when it is applied", async () => {
  const path = followEdges({ entry: "urn:entry:catalog", session: shopper }, ["urn:out:checkout"]);
  const elsewhere = await edited(navigationUrl, (document) => {
    find(document, "urn:touchpoint:web").journeys = ["urn:journey:catalog-app"];
    document.nodes.push({ id: "urn:touchpoint:kiosk", type: "Touchpoint", journeys: ["urn:journey:checkout-app"] });
    find(document, "urn:persona:shopper").touchpoints = ["urn:touchpoint:web", "urn:touchpoint:kiosk"];
  });
  await assert.rejects(compile(elsewhere, path),
    unsupported(/moves urn:out:checkout for urn:persona:shopper urn:touchpoint:web, but it is assigned to urn:persona:shopper urn:touchpoint:kiosk/));
  const nowhere = await edited(navigationUrl, (document) => { find(document, "urn:touchpoint:web").journeys = ["urn:journey:catalog-app"]; });
  await assert.rejects(compile(nowhere, path), unsupported(/No persona\/touchpoint assignment for urn:out:checkout/));
});

/** The invocation fixture with OutgoingTransitions inside the invoked dialog and beside its suspended source. */
const invocations = () => edited(invocationUrl, (document) => {
  offer(document, "urn:s:dlg-outgoing", outgoing("urn:out:dialog-again", "urn:e:dialog", "urn:c:escape"), outgoing("urn:out:same", "urn:e:dlg-outgoing", "urn:c:escape"));
  offer(document, "urn:s:step-nested", outgoing("urn:out:deep", "urn:e:other", "urn:c:escape"));
  offer(document, "urn:s:footer-0", outgoing("urn:out:footer-leave", "urn:e:other", "urn:c:escape"));
}).then((document) => withActor(document, "urn:j:site")).then((document) => {
  (find(document, "urn:tp:test").journeys as string[]).push("urn:j:other");
  return document;
});

const site = (select: Record<string, string> = {}) => ({ entry: "urn:e:site", select });

test("an OutgoingTransition cancels the invocation it is taken inside of, and is refused beside its suspended source", async () => {
  const { model, kernel } = await kernelOf(await invocations());
  const dialog = take(kernel, kernel.open(site({ "urn:j:body": "urn:e:body-outgoing" })), "urn:inv:outgoing");
  const nested = take(kernel, kernel.open(site({ "urn:j:body": "urn:e:body-wizard-nested" })), "urn:inv:wizard-nested");
  // The retained source sits in the Page composite: the whole root leaves with the body, its sibling footer and the dialog.
  for (const [configuration, edge, destination] of [
    [dialog, "urn:out:escape", "urn:j:other urn:s:other"], [dialog, "urn:out:dialog-again", "urn:j:dialog urn:s:dialog"],
    [dialog, "urn:out:same", "urn:j:dialog urn:s:dlg-outgoing"], [nested, "urn:out:deep", "urn:j:other urn:s:other"]
  ] as const) {
    const candidate = offered(kernel, configuration, edge);
    assert.deepEqual([...footprintOn(model, configuration, candidate).writes].sort(), [...configuration.journeys.keys()].sort(), edge);
    const after = kernel.apply(configuration, candidate);
    assert.deepEqual([shape(after), reused(configuration, after), after.composites.size], [[`${destination} active root`], [], 0], edge);
  }

  // Beside a suspended source: supported before the invocation, then unsupported and deferred while it runs.
  const page = kernel.open(site({ "urn:j:footer": "urn:e:footer-active" }));
  assert.equal(offered(kernel, page, "urn:out:footer-leave").supported, true);
  const shared = take(kernel, page, "urn:inv:share");
  const leave = offered(kernel, shared, "urn:out:footer-leave");
  assert.equal(leave.supported, false);
  assert.match(leave.reason!, /^leaving suspended source o\d+ while invocation urn:inv:share \(o\d+\) is active is not supported$/);
  assert.equal(kernel.denialFor(shared, leave)?.kind, "unsupported");

  // The cancellation is accepted without recording a return, and the departure from outside is refused.
  const open: ProposedStep = { open: { ...site({ "urn:j:body": "urn:e:body-outgoing" }), session: tester } };
  const invoke: ProposedStep = { move: candidateRef(offered(kernel, kernel.open(site({ "urn:j:body": "urn:e:body-outgoing" })), "urn:inv:outgoing")), session: tester };
  const replayed = applied(model, { name: "probe" }, [{ name: "escape", steps: [open, invoke, { move: candidateRef(offered(kernel, dialog, "urn:out:escape")), session: tester }] }]);
  assert.deepEqual(replayed.moves.map((item) => [item.edge, item.invocationReturn]), [["urn:inv:outgoing", undefined], ["urn:out:escape", undefined]]);
  const openPage: ProposedStep = { open: { ...site({ "urn:j:footer": "urn:e:footer-active" }), session: tester } };
  assert.throws(() => applied(model, { name: "probe" }, [{ name: "leave", steps: [openPage, { move: candidateRef(offered(kernel, page, "urn:inv:share")), session: tester }, { move: candidateRef(leave), session: tester }] }]),
    unsupported(/urn:out:footer-leave at o\d+ is not a current supported candidate/));
});

test("invocation integrity verification rejects an invocation ended, altered or preserved against what the Graph gives its movement", async () => {
  const { model, kernel } = await kernelOf(await invocations());
  const verified = (before: Configuration, candidate: Candidate, after: Configuration) =>
    verifyInvocations({ model: model.graph, before, candidate }, movementOf(model.graph, candidate)!, after);
  const rejected = (before: Configuration, candidate: Candidate, corrupted: Configuration, breach: string) =>
    assert.throws(() => verified(before, candidate, corrupted),
      unsupported(new RegExp(`^unsupported-feature: ${candidate.edge} at ${candidate.source} would ${breach}`)));

  // A completion: the invoked Journey takes its own exit. Each corruption of its materialized result is rejected.
  const shared = take(kernel, kernel.open(site()), "urn:inv:share");
  const body = occurrenceOf(shared, "urn:j:body");
  const close = offered(kernel, shared, "urn:t:close");
  const closed = kernel.apply(shared, close);
  assert.equal(verified(shared, close, closed), closed);
  const left = `leave or replace the retained source ${body.vertexOccurrence} of invocation urn:inv:share`;
  rejected(shared, close, withJourney(closed, { ...body, vertexOccurrence: "o99" }), left);
  rejected(shared, close, withJourney(closed, { ...body, journey: "urn:j:footer" }), left);
  rejected(shared, close, withJourney(closed, { ...body, status: "exited" }), left);
  rejected(shared, close, removeJourney(closed, body.id), left);
  // Only the invoked occurrence's own movement completes it, not another's claim to the same edge and exit.
  rejected(shared, { ...close, source: body.id }, closed, "end invocation urn:inv:share");

  // A move that preserves the invocation: a nested child's exit inside the invoked Journey.
  const wizard = take(kernel, kernel.open(site({ "urn:j:body": "urn:e:body-wizard-exit" })), "urn:inv:wizard-exit");
  const step = offered(kernel, wizard, "urn:t:step-done");
  const pending = kernel.apply(wizard, step);
  const invoked = [...pending.journeys.values()].find((item) => item.invokedFrom !== undefined)!;
  assert.equal(verified(wizard, step, pending), pending);
  rejected(wizard, step, removeJourney(pending, invoked.id), "end invocation urn:inv:wizard-exit");
  rejected(wizard, step, withJourney(pending, { ...invoked, invokedFrom: { ...invoked.invokedFrom!, edge: "urn:inv:other" } }), "alter invocation urn:inv:wizard-exit");

  // Application runs the same verification: a valid calculation on a configuration whose invocation lost its origin.
  const dialog = occurrenceOf(shared, "urn:j:dialog");
  const orphaned = withJourney(shared, { ...dialog, invokedFrom: { ...dialog.invokedFrom!, source: "o99" } });
  assert.throws(() => kernel.apply(orphaned, offered(kernel, orphaned, "urn:t:close")), unsupported(/would leave or replace the retained source o99 of invocation urn:inv:share/));

  // Only the real returns complete it, through a declared Transition and through a parent exit continuation, and they keep the exact source identity.
  assert.deepEqual(closed.journeys.get(body.id), body);
  assert.equal(offered(kernel, pending, "urn:t:dlg-to-exit").required, true);
  const returned = take(kernel, pending, "urn:t:dlg-to-exit");
  assert.deepEqual(returned.journeys.get(occurrenceOf(wizard, "urn:j:body").id), occurrenceOf(wizard, "urn:j:body"));
  assert.equal([...returned.journeys.values()].some((item) => item.invokedFrom !== undefined), false);

  // A completion must not preserve its invocation: a result that still holds the invoked occurrence is rejected.
  const preserved = (before: Configuration, candidate: Candidate, corrupted: Configuration, edge: string) =>
    assert.throws(() => verified(before, candidate, corrupted),
      unsupported(new RegExp(`^unsupported-feature: ${candidate.edge} at ${candidate.source} would preserve invocation ${edge} \\(o\\d+\\) although it takes a declared Transition to one of its own JourneyExits$`)));
  preserved(shared, close, withJourney(closed, dialog), "urn:inv:share");
  preserved(pending, offered(kernel, pending, "urn:t:dlg-to-exit"), withJourney(returned, invoked), "urn:inv:wizard-exit");
});
