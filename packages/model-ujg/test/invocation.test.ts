// Stage 6a invocation paths: command-backed InvokingTransitions suspend their source stay until the invoked Journey
// reaches one of its own JourneyExits, returning atomically without entering an entry or taking a return Transition.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import type { JourneyPlan, JourneyPlanOperation } from "@journey-mesh/execution-model";

import { scenarioAuthority } from "../src/planner/authority.js";
import { type Configuration, emptyConfiguration } from "../src/graph/configuration.js";
import { observableLeaves } from "../src/graph/invocation.js";
import { activateRoot, exitJourney, removeJourney, replaceVertex } from "../src/graph/scope.js";
import { createKernel } from "../src/planner/kernel.js";
import { resolveMove } from "../src/planner/walk.js";
import { compileUjgJourneyPlan, declareDiscoveredMaterializations, loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "../src/index.js";
import { buildUjgModel } from "../src/versions/ed/build.js";
import { replay } from "../src/planner/replay.js";
import type { ProposedStep, SessionKey } from "../src/planner/resolver.js";
import { occurrenceOnce } from "../src/planner/resolvers/scenario/progression.js";
import { scenarioResolver, walk as walkWith, type WalkPolicies } from "../src/planner/resolvers/scenario/resolve.js";
import { roundRobin } from "../src/planner/resolvers/scenario/scheduling.js";
import { readUjgText } from "../src/text.js";
import { edContext, find } from "./ed-fixtures.js";
import { observable, readFixture, tester, withActor } from "./support/observable.js";
import { followEdges } from "./support/resolvers.js";

type Json = Record<string, unknown>;
type Document = Json & { nodes: Json[] };

const semanticsUrl = new URL("./fixtures/ed/semantics/invocation.yamlld", import.meta.url);
const dialogUrl = new URL("./fixtures/ed/executable/dialog.yamlld", import.meta.url);
const semantics = buildUjgModel(await loadUjgDocumentGraph(semanticsUrl));
const dialogModel = buildUjgModel(await loadUjgDocumentGraph(dialogUrl));
const defaults: WalkPolicies = { progression: occurrenceOnce, scheduling: roundRobin };

const unsupported = (message: RegExp) => (error: unknown) =>
  error instanceof UjgCompileError && error.code === "unsupported-feature" && message.test(error.message);
const refs = (operation: JourneyPlanOperation) => operation.source!.references!;
const occurrence = (configuration: Configuration, journey: string) => [...configuration.journeys.values()].find((item) => item.journey === journey);
const leaves = (configuration: Configuration) => observableLeaves(configuration).map((item) => item.vertex).sort();
const take = (configuration: Configuration, edge: string) => {
  const candidate = createKernel(semantics).candidates(configuration).find((item) => item.edge === edge);
  assert.ok(candidate, `expected candidate ${edge}`);
  return { candidate, after: createKernel(semantics).apply(configuration, candidate) };
};

function page(entries: Record<string, string> = {}) {
  const { configuration: initial, occurrence: site } = activateRoot(semantics.graph, emptyConfiguration, "urn:e:site");
  const configuration = Object.keys(entries).length
    ? replaceVertex(semantics.graph, initial, site, { vertex: "urn:s:page", selection: new Map(Object.entries(entries)) })
    : initial;
  return { configuration, site, pageScope: occurrence(configuration, "urn:j:site")!.vertexOccurrence };
}

test("open and close a dialog: source suspends, offers nothing, returns to original stay with return metadata, and is observed again", async () => {
  const { configuration: start } = page({ "urn:j:body": "urn:e:body-with-local" });
  const bodyBefore = occurrence(start, "urn:j:body")!;
  assert.deepEqual(createKernel(semantics).candidates(start).filter((item) => item.source === bodyBefore.id).map((item) => item.edge).sort(), ["urn:inv:share", "urn:t:local"]);

  // Invoke: creates invoked occurrence with invokedFrom; source stays suspended and offers nothing.
  const { after: opened } = take(start, "urn:inv:share");
  const dialog = occurrence(opened, "urn:j:dialog")!;
  assert.deepEqual(dialog.invokedFrom, { edge: "urn:inv:share", source: bodyBefore.vertexOccurrence });
  assert.deepEqual(occurrence(opened, "urn:j:body"), bodyBefore);
  assert.deepEqual(createKernel(semantics).candidates(opened).filter((item) => item.source === bodyBefore.id), []);
  assert.deepEqual(leaves(opened), ["urn:s:dialog", "urn:s:footer"]);

  // Return: closing removes dialog and makes source current again with its original stay; move records edge, source and exit.
  const { candidate: closeCandidate, after: closed } = take(opened, "urn:t:close");
  assert.equal(occurrence(closed, "urn:j:dialog"), undefined);
  assert.deepEqual(occurrence(closed, "urn:j:body"), bodyBefore);
  assert.deepEqual(leaves(closed), ["urn:s:footer", "urn:s:home-local"]);
  const resolved = resolveMove(semantics, closeCandidate, opened, closed);
  assert.deepEqual(resolved.invocationReturn, { edge: "urn:inv:share", source: bodyBefore.vertexOccurrence, exit: "urn:x:dialog-closed" });
  assert.deepEqual(resolved.removed, [dialog.id]);
  assert.deepEqual(resolved.entered, []);

  // Full compile + replay of executable dialog fixture.
  const proposals = scenarioResolver().resolve({ model: dialogModel, kernel: createKernel(dialogModel) });
  const replayed = replay(dialogModel, { name: "scenario" }, proposals, undefined, scenarioAuthority(dialogModel));
  const closeMove = replayed.moves.find((item) => item.edge === "urn:t:close")!;
  const initialPage = replayed.instructions[0]!;
  assert.equal(initialPage.instruction.kind, "state");
  assert.ok(closeMove.invocationReturn);
  assert.equal(closeMove.invocationReturn.edge, "urn:inv:open-share");
  assert.equal(closeMove.invocationReturn.exit, "urn:exit:dialog-closed");
  assert.notEqual(closeMove.invocationReturn.source, initialPage.occurrence, "records source vertex occurrence, distinct from Journey occurrence");

  const plan: JourneyPlan = await compileUjgJourneyPlan(dialogUrl);
  assert.deepEqual(plan.operations.map((operation) => `${operation.kind} ${refs(operation).graphNodeId}`), [
    "state urn:state:page",
    "transition urn:inv:open-share",
    "state urn:state:dialog",
    "transition urn:t:close",
    "state urn:state:page"
  ]);
  // Assert directly that no suspended-source observation appears between invocation and return.
  const invokeIndex = plan.operations.findIndex((operation) => refs(operation).graphNodeId === "urn:inv:open-share");
  const returnIndex = plan.operations.findIndex((operation) => refs(operation).graphNodeId === "urn:t:close");
  const between = plan.operations.slice(invokeIndex + 1, returnIndex);
  assert.deepEqual(between.map((operation) => refs(operation).graphNodeId), ["urn:state:dialog"]);
  assert.equal(refs(plan.operations[0]).occurrenceId, refs(plan.operations[4]).occurrenceId);
  assert.deepEqual(plan.source!.references!.scopeLeft, []);

  // InvokingTransition lowers its Command and source-specific materialization only.
  const invokeOp = plan.operations[1];
  assert.ok(invokeOp.kind === "transition" && invokeOp.interaction.kind === "input");
  assert.deepEqual([invokeOp.from.id, invokeOp.to.id, invokeOp.observation?.surface.id], ["urn:state:page", "urn:state:dialog", "urn:command:share-surface"]);
  assert.deepEqual(invokeOp.interaction.materializations.map((item) => item.id), ["urn:material:open-share"]);
});

test("a bound invoked entry keeps its entryBinding metadata but is never opened (opensEntry: false)", async () => {
  const plan = await compileUjgJourneyPlan(dialogUrl);
  assert.deepEqual(plan.operations.filter((operation) => operation.opensEntry).map((operation) => operation.sequence), [0]);
  assert.equal(plan.operations[0].entryOpening?.entry.id, "urn:entry:app");
  const dialogState = plan.operations[2];
  assert.equal(dialogState.entry.id, "urn:entry:dialog");
  assert.equal(dialogState.entryBinding?.value, "site.dialog-direct");
  assert.equal(dialogState.opensEntry, false);
  assert.equal(dialogState.entryOpening, undefined);
  assert.ok(plan.operations.slice(1).every((operation) => operation.opensEntry === false && operation.entryOpening === undefined));
});

test("a nested composite's child exit inside an invoked Journey does not return; only the invoked Journey's own exit returns", () => {
  // Child exit with no continuation: child becomes exited, invoked Journey stays active and source stays suspended.
  const { configuration: noneStart, pageScope: noneScope } = page({ "urn:j:body": "urn:e:body-wizard-none" });
  const { after: wizardOpen } = take(noneStart, "urn:inv:wizard-none");
  const { after: childExited } = take(wizardOpen, "urn:t:step-none");
  assert.equal(occurrence(childExited, "urn:j:step-none")!.status, "exited");
  assert.ok(occurrence(childExited, "urn:j:dialog") !== undefined, "invoked Journey stays active");
  assert.ok(!leaves(childExited).includes("urn:s:wizard-none-trigger"), "source stays suspended");
  // Scenario walk reaching that state fails because the Step ends inside an active invocation.
  assert.throws(() => walkWith(semantics, noneStart, noneScope, defaults), unsupported(/Step ends with unfinished invocation urn:inv:wizard-none \(o\d+\)/));

  // Child exit with continuation to another State inside the invoked Journey stays inside invocation, then closes cleanly.
  const { configuration: summaryStart, pageScope: summaryScope } = page({ "urn:j:body": "urn:e:body-wizard-summary" });
  const summaryWalk = walkWith(semantics, summaryStart, summaryScope, defaults);
  assert.deepEqual(summaryWalk.moves.map((move) => move.candidate.edge), ["urn:inv:wizard-summary", "urn:t:step-summary", "urn:t:dlg-to-summary", "urn:t:summary-close"]);
  assert.equal(occurrence(summaryWalk.configuration, "urn:j:dialog"), undefined);
  assert.deepEqual(leaves(summaryWalk.configuration), ["urn:s:footer", "urn:s:wizard-summary-trigger"]);

  // Child exit with continuation targeting the invoked Journey's own JourneyExit returns atomically on that continuation.
  const { configuration: exitStart, pageScope: exitScope } = page({ "urn:j:body": "urn:e:body-wizard-exit" });
  const exitWalk = walkWith(semantics, exitStart, exitScope, defaults);
  assert.deepEqual(exitWalk.moves.map((move) => move.candidate.edge), ["urn:inv:wizard-exit", "urn:t:step-done", "urn:t:dlg-to-exit"]);
  const lastMove = exitWalk.moves.at(-1)!;
  const resolvedReturn = resolveMove(semantics, lastMove.candidate, lastMove.before, exitWalk.configuration);
  assert.deepEqual(resolvedReturn.invocationReturn, {
    edge: "urn:inv:wizard-exit",
    source: occurrence(exitStart, "urn:j:body")!.vertexOccurrence,
    exit: "urn:x:dialog-closed"
  });
  assert.deepEqual(leaves(exitWalk.configuration), ["urn:s:footer", "urn:s:wizard-exit-trigger"]);
});

test("co-present sibling work waits until an active invocation completes under the Scenario resolver", () => {
  const { configuration, pageScope } = page({ "urn:j:footer": "urn:e:footer-active" });
  const walked = walkWith(semantics, configuration, pageScope, defaults);
  assert.deepEqual(walked.moves.map((move) => move.candidate.edge), ["urn:inv:share", "urn:t:close", "urn:t:footer-step"]);
  assert.equal(walked.endpoint, "quiescent");
  assert.deepEqual(leaves(walked.configuration), ["urn:s:footer-1", "urn:s:home"]);
});

test("a departure that cancels the invocation ends the Step walk by leaving its subject, with nothing unfinished", () => {
  const { configuration: start, pageScope } = page({ "urn:j:body": "urn:e:body-outgoing" });
  const walked = walkWith(semantics, start, pageScope, defaults);
  assert.deepEqual([walked.moves.map((move) => move.candidate.edge), walked.endpoint], [["urn:inv:outgoing", "urn:out:escape"], "exit"]);
  assert.deepEqual(leaves(walked.configuration), ["urn:s:other"]);
});

test("structural invocations expose execution gaps and preserve scope constraints", () => {
  // 1. Commandless InvokingTransition.
  const { configuration: quietStart, pageScope: quietScope } = page({ "urn:j:body": "urn:e:body-commandless" });
  const quiet = createKernel(semantics).candidates(quietStart).find((item) => item.edge === "urn:inv:quiet")!;
  assert.equal(quiet.supported, false);
  assert.match(quiet.reason!, /urn:inv:quiet at o\d+: an InvokingTransition without a Command is not supported/);
  assert.ok(walkWith(semantics, quietStart, quietScope, defaults).moves.some((move) => move.candidate.edge === "urn:inv:quiet"));

  // 2. EntrySelector InvokingTransition.
  const { configuration: selStart, pageScope: selScope } = page({ "urn:j:body": "urn:e:body-selector" });
  const sel = createKernel(semantics).candidates(selStart).find((item) => item.edge === "urn:inv:select")!;
  assert.equal(sel.supported, false);
  assert.match(sel.reason!, /EntrySelector destination.*structurally possible but unresolved/);
  assert.throws(() => walkWith(semantics, selStart, selScope, defaults), unsupported(/Unresolved branch.*urn:inv:select/));

  // 3. Step ending inside an invocation.
  const { configuration: stuckStart, pageScope: stuckScope } = page({ "urn:j:body": "urn:e:body-stuck" });
  assert.throws(() => walkWith(semantics, stuckStart, stuckScope, defaults), unsupported(/Step ends with unfinished invocation urn:inv:stuck \(o\d+\)/));

  // 4. Leaving the source first (cancellation from outside). A sibling CompositionTransition is legal Graph this binding does not
  // support; the retained CompositeState's own Transition and exit continuation are supported but not permitted.
  const kernel = createKernel(semantics);
  const held = (configuration: Configuration, edge: string) => {
    const candidate = createKernel(semantics).candidates(configuration).find((item) => item.edge === edge)!;
    return [candidate.supported, kernel.denialFor(configuration, candidate)?.kind];
  };
  const { configuration: compStart } = page({ "urn:j:footer": "urn:e:footer-comp" });
  const { after: compOpen } = take(compStart, "urn:inv:share");
  assert.deepEqual(held(compOpen, "urn:t:leave-page"), [false, "constraint"]);
  const replaceBody = createKernel(semantics).candidates(compOpen).find((item) => item.edge === "urn:ct:replace-body")!;
  assert.equal(replaceBody.supported, false);
  assert.match(replaceBody.reason!, /leaving suspended source o\d+ while invocation urn:inv:share \(o\d+\) is active is not supported/);
  const keepBody = createKernel(semantics).candidates(compOpen).find((item) => item.edge === "urn:ct:keep-body")!;
  assert.equal(keepBody.supported, false);
  assert.match(keepBody.reason!, /leaving suspended source o\d+ while invocation urn:inv:share \(o\d+\) is active is not supported/);

  const { configuration: contStart } = page({ "urn:j:footer": "urn:e:footer-exit" });
  const { after: contOpen } = take(contStart, "urn:inv:share");
  const footerExited = exitJourney(contOpen, occurrence(contOpen, "urn:j:footer")!.id, "urn:x:footer-done");
  assert.deepEqual(held(footerExited, "urn:t:footer-left"), [true, "constraint"]);
});

test("a nested invocation is performed, directly and from a nested composite; occurrence-once leaves the outer one unfinished", () => {
  // Once the inner invocation returns, its source stay has already decided, so the Scenario walk cannot complete the outer one.
  const nested = [
    ["urn:e:body-nested-inv", "urn:inv:nested", "urn:inv:inner"],
    ["urn:e:body-wizard-nested", "urn:inv:wizard-nested", "urn:inv:deep-inner"]
  ] as const;
  for (const [entry, outer, inner] of nested) {
    const { configuration: start, pageScope } = page({ "urn:j:body": entry });
    const { after: opened } = take(start, outer);
    assert.equal(createKernel(semantics).candidates(opened).find((item) => item.edge === inner)!.supported, true);
    assert.deepEqual(createKernel(semantics).permittedMoves(opened).map((item) => item.edge), [inner]);
    assert.throws(() => walkWith(semantics, start, pageScope, defaults), unsupported(new RegExp(`Step ends with unfinished invocation ${outer} \\(o\\d+\\)`)));
  }
});

test("guarded and Effect-bearing InvokingTransitions are valid UJG at the pinned ED but stay unsupported for execution", async () => {
  const example = readUjgText(await readFile(new URL("./fixtures/ed/spec/condition-example-07.yamlld", import.meta.url), "utf8")) as Document;
  const invokingAt = async (document: Document) => {
    const model = buildUjgModel(await loadUjgDocumentGraph(structuredClone(document) as UjgDocument));
    const { configuration } = activateRoot(model.graph, emptyConfiguration, "urn:ujg:entry:article");
    return createKernel(model).candidates(configuration).find((item) => item.edge === "urn:ujg:it:adjust-privacy-settings")!;
  };

  const guarded = await invokingAt(example);
  assert.equal(guarded.supported, false);
  assert.equal(guarded.reason, "guarded movement selection needs Condition resolution");

  const effectful = structuredClone(example);
  (effectful["@context"] as string[]).push(edContext("effect"));
  effectful.nodes = effectful.nodes.filter((node) => node.type !== "ConditionalTransitionSet");
  const invoking = find(effectful, "urn:ujg:it:adjust-privacy-settings");
  delete invoking.condition;
  invoking.effect = "urn:ujg:effect:open-privacy";
  effectful.nodes.push({ id: "urn:ujg:effect:open-privacy", type: "Effect" });
  const withEffect = await invokingAt(effectful);
  assert.equal(withEffect.supported, false);
  assert.match(withEffect.reason!, /^urn:ujg:it:adjust-privacy-settings at o\d+: InvokingTransition with Effect is not supported$/);
});

test("replay accepts sibling movement during an invocation and rejects retained parent moves, other sessions, opening, arriving and ending", async () => {
  const document = withActor(observable(await readFixture(semanticsUrl)), "urn:j:site");
  const model = buildUjgModel(await loadUjgDocumentGraph(document as unknown as UjgDocument));
  const openPage = { open: { entry: "urn:e:site", select: { "urn:j:footer": "urn:e:footer-active" }, session: tester } } as const;
  const started = createKernel(model).open(openPage.open);
  const body = occurrence(started, "urn:j:body")!.id;
  const footer = occurrence(started, "urn:j:footer")!.id;
  const site = occurrence(started, "urn:j:site")!.id;
  const invokeStep: ProposedStep = { move: { rule: "invocation", edge: "urn:inv:share", source: body, sourceVertex: started.journeys.get(body)!.vertexOccurrence , toEntry: "urn:e:dialog" }, session: tester };

  const probe = (steps: readonly ProposedStep[]) => replay(model, { name: "probe" }, [{ name: "custom", steps }]);

  // An available sibling moves during the invocation, which still has to complete before the proposal can end.
  assert.throws(() => probe([openPage, invokeStep, { move: { rule: "transition", edge: "urn:t:footer-step", source: footer, sourceVertex: started.journeys.get(footer)!.vertexOccurrence }, session: tester }]),
    unsupported(/Resolver probe proposal custom: ends while invocation urn:inv:share \(o\d+\) is active in urn:p:tester urn:tp:test$/));

  // Attempting to leave the source first via parent Transition is rejected.
  assert.throws(() => probe([openPage, invokeStep, { move: { rule: "transition", edge: "urn:t:leave-page", source: site, sourceVertex: started.journeys.get(site)!.vertexOccurrence }, session: tester }]),
    unsupported(/Resolver probe proposal custom: urn:t:leave-page at o\d+ is proposed while invocation urn:inv:share \(o\d+\) is active$/));

  // Reopening a session, arriving at a subject, or ending while an invocation is active is rejected.
  assert.throws(() => probe([openPage, invokeStep, openPage]),
    unsupported(/Resolver probe proposal custom: opens urn:e:site while invocation urn:inv:share \(o\d+\) is active in urn:p:tester urn:tp:test$/));
  assert.throws(() => probe([openPage, invokeStep, { arrive: { session: tester, subject: "urn:s:page" } }]),
    unsupported(/Resolver probe proposal custom: arrives at urn:s:page while invocation urn:inv:share \(o\d+\) is active in urn:p:tester urn:tp:test$/));
  assert.throws(() => probe([openPage, invokeStep]),
    unsupported(/Resolver probe proposal custom: ends while invocation urn:inv:share \(o\d+\) is active in urn:p:tester urn:tp:test$/));

  // Moving in another open session while an invocation is active is rejected.
  const multiDoc = structuredClone(document);
  multiDoc.nodes.push(
    { id: "urn:tp:other", type: "Touchpoint", journeys: ["urn:j:other"] },
    { id: "urn:p:bob", type: "Persona", touchpoints: ["urn:tp:other"] }
  );
  const multiModel = buildUjgModel(await loadUjgDocumentGraph(multiDoc as unknown as UjgDocument));
  const bob: SessionKey = { personaId: "urn:p:bob", touchpointId: "urn:tp:other" };
  const openBob = { open: { entry: "urn:e:other", session: bob } } as const;
  const bobOcc = occurrence(createKernel(multiModel).open(openBob.open), "urn:j:other")!.id;
  assert.throws(
    () => replay(multiModel, { name: "probe" }, [{ name: "custom", steps: [openBob, openPage, invokeStep, { move: { rule: "transition", edge: "urn:t:other-close", source: bobOcc, sourceVertex: createKernel(multiModel).open(openBob.open).journeys.get(bobOcc)!.vertexOccurrence }, session: bob }] }]),
    unsupported(/Resolver probe proposal custom: urn:t:other-close at o\d+ is proposed while invocation urn:inv:share \(o\d+\) is active$/)
  );

  // Sibling movement interleaves with the invocation in the same session, before and after it completes.
  const interleaved = ["urn:inv:share", "urn:t:footer-step", "urn:t:close"];
  const plan = await compileUjgJourneyPlan(document as unknown as UjgDocument, followEdges(openPage.open, interleaved));
  assert.deepEqual(plan.operations.filter((operation) => operation.kind !== "state").map((operation) => refs(operation).graphNodeId), interleaved);
});

test("a sibling moves while the invocation is active, the retained CompositeState does not, and the return keeps the sibling's progress", () => {
  const { configuration: start } = page({ "urn:j:footer": "urn:e:footer-active" });
  const { after: opened } = take(start, "urn:inv:share");

  const all = createKernel(semantics).candidates(opened);
  const leavePage = all.find((item) => item.edge === "urn:t:leave-page")!;
  assert.equal(leavePage.resolvable, true, "retention denies structural permission");
  assert.equal(leavePage.supported, false, "Command-backed CompositeState departure is unsupported");
  assert.deepEqual(createKernel(semantics).permittedMoves(opened).map((item) => item.edge), ["urn:t:footer-step", "urn:t:close"]);
  assert.throws(() => createKernel(semantics).apply(opened, leavePage), /not permitted while invocation urn:inv:share \(o\d+\) is active/);

  // The sibling advances while the dialog stays open and the source stays suspended; the return does not undo it.
  const { after: stepped } = take(opened, "urn:t:footer-step");
  assert.deepEqual(leaves(stepped), ["urn:s:dialog", "urn:s:footer-1"]);
  assert.deepEqual(occurrence(stepped, "urn:j:dialog"), occurrence(opened, "urn:j:dialog"));
  const { after: closed } = take(stepped, "urn:t:close");
  assert.deepEqual(leaves(closed), ["urn:s:footer-1", "urn:s:home"]);
  assert.deepEqual(occurrence(closed, "urn:j:body"), occurrence(start, "urn:j:body"));

  // resolveMove records invocationReturn only when exiting via the invoked Journey's own exit with the source still alive.
  const dialog = occurrence(opened, "urn:j:dialog")!;
  const synthetic = { ...all.find((item) => item.edge === "urn:t:close")!, target: "urn:s:away" };
  assert.equal(resolveMove(semantics, synthetic, opened, removeJourney(opened, dialog.id)).invocationReturn, undefined);
  const withoutBoth = removeJourney(removeJourney(opened, dialog.id), occurrence(opened, "urn:j:body")!.id);
  assert.equal(resolveMove(semantics, all.find((item) => item.edge === "urn:t:close")!, opened, withoutBoth).invocationReturn, undefined);
});

test("only the retained CompositeState is Graph-constrained during an invocation; a sibling that would leave the suspended source is a binding deferral (spec 341, 343)", () => {
  const { configuration: start } = page({ "urn:j:footer": "urn:e:footer-comp" });
  const { after: opened } = take(start, "urn:inv:share");
  const kernel = createKernel(semantics);
  const denial = (edge: string) => kernel.denialFor(opened, kernel.candidates(opened).find((item) => item.edge === edge)!)?.kind;
  assert.equal(denial("urn:t:close"), undefined);
  assert.equal(denial("urn:t:leave-page"), "constraint");
  // Replacing or re-entering the suspended source is legal Graph that would cancel the invocation downward.
  assert.deepEqual(["urn:ct:replace-body", "urn:ct:keep-body"].map(denial), ["unsupported", "unsupported"]);
  assert.deepEqual(kernel.permittedMoves(opened).map((item) => item.edge), ["urn:t:close"]);
  assert.equal(kernel.completionBlocker(opened)?.kind, "constraint");
});

test("coverage evidence for invocation returns: alternative dialog exits are not scopeLeft, while removed nested children are", async () => {
  // Dialog with two exits (Close and Cancel): choosing Close is a local branch choice, not a removed child scope,
  // so neither Close nor Cancel enters scopeLeft; Cancel was discovered (not in notReached) while unvisited dialog edges stay notReached.
  const altDoc = withActor(observable(await readFixture(semanticsUrl)), "urn:j:site");
  const dialogJourney = altDoc.nodes.find((node) => node.id === "urn:j:dialog")!;
  (dialogJourney.exits as Json[]).push({ id: "urn:x:dialog-cancelled", type: "JourneyExit" });
  (dialogJourney.transitions as Json[]).push({ id: "urn:t:cancel", type: "Transition", from: "urn:s:dialog", to: "urn:x:dialog-cancelled", command: "urn:c:close" });
  const openPage = { entry: "urn:e:site", session: tester } as const;
  const altPlan = await compileUjgJourneyPlan(altDoc as unknown as UjgDocument, followEdges(openPage, ["urn:inv:share", "urn:t:close"]));
  assert.deepEqual(altPlan.source!.references!.scopeLeft, []);
  const unreached = altPlan.source!.references!.notReached as string[];
  assert.ok(!unreached.includes("urn:t:cancel"), "offered alternative dialog exit was discovered at urn:s:dialog");
  assert.ok(unreached.includes("urn:t:summary-close"), "unvisited dialog edges remain in notReached");

  // Dialog at a multi-child composite returning via exit-continuation: the removed sibling child's pending work IS recorded in scopeLeft.
  const wizardDoc = withActor(observable(await readFixture(semanticsUrl)), "urn:j:site");
  const wizardDialog = wizardDoc.nodes.find((node) => node.id === "urn:j:dialog")!;
  const wizardComposite = (wizardDialog.states as Json[]).find((state) => state.id === "urn:s:dlg-wizard-exit")!;
  (wizardComposite.subjourneys as string[]).push("urn:j:step-none");
  const wizardOpen = { entry: "urn:e:site", select: { "urn:j:body": "urn:e:body-wizard-exit" }, session: tester } as const;
  const wizardPlan = await compileUjgJourneyPlan(wizardDoc as unknown as UjgDocument, followEdges(wizardOpen, ["urn:inv:wizard-exit", "urn:t:step-done", "urn:t:dlg-to-exit"]));
  const left = wizardPlan.source!.references!.scopeLeft as string[];
  assert.equal(left.length, 1);
  assert.match(left[0], /urn:t:step-none at urn:j:step-none \(o\d+\) left by urn:t:dlg-to-exit: its scope was left \(available\)/);
});

test("invoking a Journey assigned to a conflicting Persona or Touchpoint fails assignment validation instead of silently lowering", async () => {
  const document = readUjgText(await readFile(dialogUrl, "utf8")) as Document;
  document.nodes.push(
    { id: "urn:touchpoint:mobile", type: "Touchpoint", journeys: ["urn:journey:dialog"] },
    { id: "urn:persona:admin", type: "Persona", touchpoints: ["urn:touchpoint:mobile"] }
  );
  await assert.rejects(
    compileUjgJourneyPlan(document as unknown as UjgDocument),
    unsupported(/Conflicting persona\/touchpoint assignment for urn:inv:open-share/)
  );

  // Same Persona and Touchpoint explicitly listing the invoked Journey compiles cleanly.
  const sameActor = readUjgText(await readFile(dialogUrl, "utf8")) as Document;
  const webTouchpoint = sameActor.nodes.find((node) => node.id === "urn:touchpoint:web")!;
  (webTouchpoint.journeys as string[]).push("urn:journey:dialog");
  const plan = await compileUjgJourneyPlan(sameActor as unknown as UjgDocument);
  assert.deepEqual(plan.operations.filter((operation) => operation.kind !== "state").map((operation) => refs(operation).graphNodeId), ["urn:inv:open-share", "urn:t:close"]);

  // A nested child Journey inside an invoked Journey with a conflicting assignment is also rejected.
  const nestedDoc = withActor(observable(await readFixture(semanticsUrl)), "urn:j:site");
  nestedDoc.nodes.push(
    { id: "urn:tp:other", type: "Touchpoint", journeys: ["urn:j:step-done"] },
    { id: "urn:p:bob", type: "Persona", touchpoints: ["urn:tp:other"] }
  );
  await assert.rejects(
    compileUjgJourneyPlan(nestedDoc as unknown as UjgDocument, followEdges({ entry: "urn:e:site", select: { "urn:j:body": "urn:e:body-wizard-exit" }, session: tester }, ["urn:inv:wizard-exit", "urn:t:step-done", "urn:t:dlg-to-exit"])),
    unsupported(/Conflicting persona\/touchpoint assignment for urn:inv:wizard-exit/)
  );
});

test("discovered materializations can be written for an InvokingTransition", async () => {
  const document = readUjgText(await readFile(dialogUrl, "utf8")) as Document;
  const { document: written, writes } = declareDiscoveredMaterializations(document, [{
    testId: "test", inputModeId: "pointer", operationId: "op", transitionId: "urn:inv:open-share",
    modalityId: "observability:pointer", status: "found",
    steps: [{ kind: "move", moveKindId: "operability:pointAt", locatorId: "urn:command:share-locator" }, { kind: "activation" }]
  }]);
  assert.deepEqual(writes, [{ transitionId: "urn:inv:open-share", modalityId: "observability:pointer", outcome: "added", materializationId: "urn:materialization:inv:open-share:pointer" }]);
  const plan = await compileUjgJourneyPlan(written as unknown as UjgDocument);
  const invokeOp = plan.operations.find((operation) => operation.kind === "transition" && operation.transition.id === "urn:inv:open-share");
  assert.ok(invokeOp?.kind === "transition" && invokeOp.interaction.kind === "input");
  assert.deepEqual(invokeOp.interaction.materializations.map((item) => item.id).sort(), ["urn:material:open-share", "urn:materialization:inv:open-share:pointer"]);
});
