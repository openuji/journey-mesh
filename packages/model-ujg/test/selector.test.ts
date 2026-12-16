// Checkpoint 1 acceptance and regression tests: step-level Selector contract, explicit semantic selection,
// cursor ownership (proposed vs. accepted), batch proposalSelector adapter, observation scope (including
// unidentified sibling StateCollections and awaitsMember across enclosing scopes/invocations), and explicit completion.
import assert from "node:assert/strict";
import test from "node:test";

import { compileUjgJourneyPlan, loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "../src/index.js";
import { candidateRef } from "../src/graph/candidates.js";
import { observableLeaves } from "../src/graph/invocation.js";
import { awaitsMember, type Instruction } from "../src/instruction.js";
import { scenarioAuthority, stepProvenance } from "../src/planner/authority.js";
import { asKernelView, createKernel } from "../src/planner/kernel.js";
import { replay } from "../src/planner/replay.js";
import { sessionId, type PathProposal, type ProposedStep, type Selector, type SessionKey } from "../src/planner/resolver.js";
import { scenarioOptions } from "../src/planner/resolvers/scenario/options.js";
import { scenarioSelector } from "../src/planner/resolvers/scenario/resolve.js";
import { collectProposal, driveSelector, proposalSelector, semanticSessionOf, semanticViewOf, stepSelector } from "../src/planner/selector.js";
import { buildUjgModel } from "../src/versions/ed/build.js";
import { focusRestoreCheckProvider } from "../../focus/src/provider.js";
import { edContext } from "./ed-fixtures.js";
import { concreteFiles, fileMember, fileRepresentation, optionMember } from "./support/concrete.js";
import { acquire, filesMenu, renameSelect, request } from "./support/files-page.js";
import { graphOf } from "./support/graph.js";
import { modelWith } from "./support/model.js";
import { observable, readFixture, tester, withActor } from "./support/observable.js";
import { members as renameMembers, model as renameModel, withFiles, withMenu, withSelection } from "./support/renaming.js";
import { dialogSelect, stayFor, websiteSelect, withSelect } from "./support/resolvers.js";

const executable = (name: string) => new URL(`./fixtures/ed/executable/${name}`, import.meta.url);
const unsupported = (message: RegExp) => (error: unknown) =>
  error instanceof UjgCompileError && error.code === "unsupported-feature" && message.test(error.message);

test("explicit semantic selection resolves reference experiences without naming member border transitions or scheduling", async () => {
  // files-menu: 4 semantic commands drive entering files, member navigation (Open -> Share -> Rename), EntrySelector, and Save.
  const iterations = await acquire(undefined, request);
  const final = iterations.at(-1)!.path;
  assert.equal(final.frontier, undefined);
  assert.deepEqual(
    final.steps.filter((step) => step.kind !== "state").map((step) => step.source?.references?.graphNodeId),
    ["urn:t:select", "urn:t:open-options", "urn:t:option-border", "urn:t:option-border", "urn:t:rename", "urn:t:submit"]
  );
  // Omitting select on files-menu / website / dialog fails closed without automatic progression.
  await assert.rejects(compileUjgJourneyPlan(filesMenu, { journeyId: "urn:scenario:rename", resolver: { use: "scenario", options: { members: { "urn:collection:files": "urn:locator:notes-file" } } } }), (error: unknown) => error instanceof UjgCompileError);
  await assert.rejects(compileUjgJourneyPlan(executable("website.yamlld")), unsupported(/Ambiguous selection|exceeds 256/));
  await assert.rejects(compileUjgJourneyPlan(executable("dialog.yamlld")), unsupported(/exceeds 256/));
  // Explicit semantic selection compiles dialog and website with zero named policies.
  const dialog = await compileUjgJourneyPlan(executable("dialog.yamlld"), { ...withSelect(dialogSelect), checks: ["focus/restore"], checkProviders: { "focus/restore": focusRestoreCheckProvider } });
  assert.equal(dialog.checks?.length, 1);
  assert.ok(dialog.operations.every((op) => !("resolverPolicies" in (op.source?.references ?? {}))));
});

test("scenario options and selection validation fail closed and remain invariant to serialization order", async () => {
  const websiteUrl = executable("website.yamlld");
  const model = buildUjgModel(await loadUjgDocumentGraph(websiteUrl));
  assert.throws(() => scenarioOptions(model, { bogus: true }), unsupported(/no option bogus/));
  assert.throws(() => scenarioOptions(model, { completion: "maybe" }), unsupported(/completion/));
  assert.throws(() => scenarioOptions(model, { select: "bad" }), unsupported(/select/));
  assert.throws(() => scenarioOptions(model, { select: [{}] }), unsupported(/select\[0\]/));
  assert.throws(() => scenarioOptions(model, { select: [{ command: "urn:missing:cmd" }] }), unsupported(/unknown Command urn:missing:cmd/));
  assert.throws(() => scenarioOptions(model, { select: [{ observe: "urn:missing:state" }] }), unsupported(/unknown State urn:missing:state/));
  assert.throws(() => scenarioOptions(model, { select: [{ command: "urn:command:submit", observe: "urn:state:sent" }] }), unsupported(/select\[0\]/));
  assert.throws(() => scenarioOptions(model, { select: [{ member: { collection: "urn:missing:col", locator: "urn:missing:loc" } }] }), unsupported(/unknown StateCollection urn:missing:col/));
  await assert.rejects(compileUjgJourneyPlan(websiteUrl, { resolver: { use: "scenario", policies: { progression: "occurrence-once" } } }), unsupported(/no named policies/));

  // not-offered, trailing unconsumed selection, and serialization-order-invariant ambiguity.
  await assert.rejects(compileUjgJourneyPlan(websiteUrl, withSelect([{ command: "urn:command:submit" }])), unsupported(/is not offered/));
  // Trailing selection after the final Step already exited its subject fails closed as unconsumed.
  const outgoing = await readFixture(executable("outgoing-navigation.yamlld")) as Record<string, unknown> & { nodes: Record<string, unknown>[] };
  outgoing.nodes = outgoing.nodes.filter((node) => node.id !== "urn:step:pay");
  await assert.rejects(
    compileUjgJourneyPlan(outgoing as unknown as UjgDocument, withSelect([{ command: "urn:command:checkout" }, { command: "urn:command:checkout" }])),
    unsupported(/Unconsumed selection after Scenario/)
  );
  await assert.rejects(compileUjgJourneyPlan(executable("minimal.yamlld"), withSelect([{ observe: "urn:done" }])), unsupported(/not an active State/));

  const header = await readFixture(executable("header.yamlld")) as Record<string, unknown> & { nodes: Record<string, unknown>[] };
  const reversed = structuredClone(header);
  reversed.nodes.reverse();
  for (const node of reversed.nodes) {
    if (Array.isArray(node.states)) for (const s of node.states as Record<string, unknown>[]) if (Array.isArray(s.toEntryTransitions)) s.toEntryTransitions.reverse();
  }
  let firstError = "";
  let secondError = "";
  await compileUjgJourneyPlan(header as unknown as UjgDocument, { journeyId: "urn:scenario:browse", ...withSelect([{ journey: "urn:journey:header" }]) }).catch((error: Error) => { firstError = error.message; });
  await compileUjgJourneyPlan(reversed as unknown as UjgDocument, { journeyId: "urn:scenario:browse", ...withSelect([{ journey: "urn:journey:header" }]) }).catch((error: Error) => { secondError = error.message; });
  assert.match(firstError, /Ambiguous selection in urn:step:browse: urn:ct:open-category, urn:ct:open-overview/);
  assert.equal(secondError, firstError);

  // Held selection (transition on suspended source or retained parent while invocation is active).
  await assert.rejects(
    compileUjgJourneyPlan(executable("account-notifications.yamlld"), {
      journeyId: "urn:scenario:close",
      ...withSelect([
        { command: "urn:command:open-settings" },
        { command: "urn:command:read" },
        { command: "urn:command:dismiss" },
        { transition: "urn:t:all-clear" }
      ])
    }),
    unsupported(/is held: urn:t:all-clear/)
  );
});

test("cursor ownership: already-satisfied member objective does not finish the sequence; subsequent selection still executes", async () => {
  const model = buildUjgModel(await loadUjgDocumentGraph(concreteFiles));
  const base = fileRepresentation(["a", "b", "c"]);
  // Arrive directly at file b and option rename so both member objectives are already satisfied on entry.
  const representation = {
    ...base,
    structure: {
      ...base.structure,
      arrivals: [
        { entry: "urn:e:files", scope: [{ journey: "urn:j:app" }, { journey: "urn:j:files", via: "urn:s:frame" }], members: [fileMember("b")] },
        { entry: "urn:e:options", scope: [{ journey: "urn:j:app" }, { journey: "urn:j:files", via: "urn:s:frame", member: { collection: "urn:collection:files", key: "b" } }, { journey: "urn:j:options", via: "urn:s:row" }], members: [optionMember("b", "rename")] }
      ]
    }
  };
  const kernel = asKernelView(createKernel(model, representation));
  const parsed = scenarioOptions(model, {
    select: [
      { member: { collection: "urn:collection:files", locator: "urn:fixture:locator:file-b" } },
      { command: "urn:c:edit" },
      { command: "urn:c:submit" }
    ]
  });
  const authority = scenarioAuthority(model);
  const selector = scenarioSelector(model, parsed, authority);
  let view = semanticViewOf(new Map(), kernel);
  let cursor = selector.initialContext();
  const edges: string[] = [];
  for (;;) {
    const outcome = stepSelector(model, view, selector, cursor);
    if (outcome.kind === "complete") break;
    assert.equal(outcome.kind, "accepted");
    cursor = outcome.acceptedContext;
    view = outcome.view;
    if ("move" in outcome.step) edges.push(outcome.step.move.edge);
  }
  assert.deepEqual(edges, ["urn:t:edit", "urn:t:submit"], "subsequent commands ran after skipping already-satisfied member objective");
  assert.equal(cursor.selectionIndex, 3);
});

test("cursor ownership: missing evidence (needs) preserves acceptedContext even if a selector proposes another, and retry succeeds after acquisition", () => {
  const parsed = scenarioOptions(renameModel, {
    members: { "urn:collection:files": "urn:locator:notes-file" },
    select: [{ command: "urn:c:select" }, { command: "urn:c:open-options" }, { command: "urn:c:rename" }, { command: "urn:c:submit" }]
  });
  const authority = scenarioAuthority(renameModel, undefined, undefined, parsed.members);
  const selector = scenarioSelector(renameModel, parsed, authority);

  // Stage 1: empty representation -> enter succeeds, then { command: "urn:c:select" } returns needs without advancing selectionIndex.
  const emptyKernel = asKernelView(createKernel(renameModel, {}));
  const entered = stepSelector(renameModel, semanticViewOf(new Map(), emptyKernel), selector, selector.initialContext());
  assert.equal(entered.kind, "accepted");
  const beforeNeeds = entered.acceptedContext;
  assert.equal(beforeNeeds.selectionIndex, 0);
  const waiting = stepSelector(renameModel, entered.view, selector, beforeNeeds);
  assert.equal(waiting.kind, "needs");
  assert.equal(waiting.frontier.kind, "entering");
  assert.equal(waiting.acceptedContext, beforeNeeds, "needs leaves acceptedContext identical");
  assert.equal(waiting.acceptedContext.selectionIndex, 0);

  // Even a custom selector returning a mutated proposedContext on `needs` cannot advance acceptedContext.
  const leaky: Selector<number> = {
    name: "leaky",
    initialContext: () => 10,
    select: () => ({ context: 99, decision: { kind: "needs", frontier: waiting.frontier } })
  };
  const leakyOutcome = stepSelector(renameModel, entered.view, leaky, 10);
  assert.equal(leakyOutcome.kind, "needs");
  assert.equal(leakyOutcome.acceptedContext, 10);
  assert.equal(leakyOutcome.proposedContext, 99);

  // Stage 2: acquire files, retry the exact same selectionIndex (0) -> now accepted and advances to 1.
  const filesKernel = asKernelView(createKernel(renameModel, withSelection(withMenu(withFiles()))));
  const reopened = stepSelector(renameModel, semanticViewOf(new Map(), filesKernel), selector, selector.initialContext());
  assert.equal(reopened.kind, "accepted");
  const retried = stepSelector(renameModel, reopened.view, selector, reopened.acceptedContext);
  assert.equal(retried.kind, "accepted");
  assert.equal("move" in retried.step && retried.step.move.edge, "urn:t:select");
  assert.equal(retried.acceptedContext.selectionIndex, 1);
});

test("cursor ownership: required exit continuations do not consume selectionIndex, and rejected decisions preserve acceptedContext", async () => {
  const model = buildUjgModel(await loadUjgDocumentGraph(executable("continuation.yamlld")));
  const kernel = asKernelView(createKernel(model));
  const parsed = scenarioOptions(model, { select: [{ command: "urn:c:go" }, { command: "urn:c:finish" }] });
  const authority = scenarioAuthority(model);
  const selector = scenarioSelector(model, parsed, authority);
  let view = semanticViewOf(new Map(), kernel);
  let cursor = selector.initialContext();
  const trace: [string, number][] = [];
  for (;;) {
    const outcome = stepSelector(model, view, selector, cursor);
    if (outcome.kind === "complete") break;
    assert.equal(outcome.kind, "accepted");
    cursor = outcome.acceptedContext;
    view = outcome.view;
    if ("move" in outcome.step) trace.push([outcome.step.move.edge, cursor.selectionIndex]);
  }
  assert.deepEqual(trace, [["urn:t:go", 1], ["urn:t:to-wizard", 1], ["urn:t:finish", 2]]);

  // Rejected selection: proposedContext differs from acceptedContext, and acceptedContext stays unchanged.
  const session: SessionKey = { personaId: "urn:p:ann", touchpointId: "urn:tp:web" };
  const opened = kernel.open({ entry: "urn:e:app" });
  const finishModel = model.graph.transitions.get("urn:t:finish")!;
  const bad: Selector<string> = {
    name: "bad",
    initialContext: () => "cursor-0",
    select: () => ({
      context: "cursor-1",
      decision: {
        kind: "move", session,
        candidate: { rule: "transition", edge: finishModel.id, source: "o3", from: { vertex: "urn:s:step-two", vertexOccurrence: "o999", scope: [{ journey: "urn:j:app" }] } }
      }
    })
  };
  const rejected = stepSelector(model, semanticViewOf(new Map([[sessionId(session), semanticSessionOf(session, kernel, opened)]]), kernel), bad, "cursor-0");
  assert.equal(rejected.kind, "rejected");
  assert.equal(rejected.acceptedContext, "cursor-0");
  assert.equal(rejected.proposedContext, "cursor-1");
});

test("an ordinary Scenario move applies nothing; only bounded member lookahead does", async () => {
  /** How often the Scenario selector itself applies a move over a whole drive; the stepper's own applies are not counted. */
  const lookaheads = (model: typeof renameModel, kernel: ReturnType<typeof asKernelView>, options: Record<string, unknown>) => {
    const parsed = scenarioOptions(model, options);
    const selector = scenarioSelector(model, parsed, scenarioAuthority(model, undefined, undefined, parsed.members));
    let applied = 0;
    const counted: typeof selector = {
      ...selector,
      select: (current, view, context) => selector.select(current, {
        ...view, kernel: { ...view.kernel, apply: (configuration, move) => (applied++, view.kernel.apply(configuration, move)) }
      }, context)
    };
    const { proposal } = driveSelector(model, kernel, "lookahead", counted, 64);
    return { applied, moves: proposal.steps.filter((step) => "move" in step).length, frontier: proposal.frontier?.kind };
  };

  const website = buildUjgModel(await loadUjgDocumentGraph(executable("website.yamlld")));
  assert.deepEqual(lookaheads(website, asKernelView(createKernel(website)), { select: websiteSelect }), { applied: 0, moves: 2, frontier: undefined });

  const renaming = asKernelView(createKernel(renameModel, withSelection(withMenu(withFiles()))));
  const member = lookaheads(renameModel, renaming, { members: renameMembers, select: renameSelect });
  assert.ok(member.moves > 0 && member.applied > 0, JSON.stringify(member));
});

test("proposalSelector adapts batch PathProposals (including frontier and evidence) step by step", async () => {
  const model = buildUjgModel(await loadUjgDocumentGraph(executable("minimal.yamlld")));
  const kernel = asKernelView(createKernel(model));
  const proposal: PathProposal = { name: "batch", steps: [{ open: { entry: "urn:entry", session: tester } }], evidence: { note: ["from-batch"] } };
  const adapted = proposalSelector(proposal);
  const view = semanticViewOf(new Map(), kernel);
  const first = stepSelector(model, view, adapted, adapted.initialContext());
  assert.equal(first.kind, "accepted");
  assert.equal(first.acceptedContext, 1);
  const done = stepSelector(model, first.view, adapted, first.acceptedContext);
  assert.equal(done.kind, "complete");
  assert.deepEqual(done.evidence, { note: ["from-batch"] });
  assert.deepEqual(collectProposal(model, view, proposal), proposal);
});

test("observation scope omits unselected identified and unidentified StateCollection siblings and records unobserved evidence", async () => {
  const doc = withActor(observable({
    "@context": ["core", "graph", "observability", "operability", "scenario"].map(edContext),
    id: "urn:doc:unidentified-sibling", type: "UJGDocument",
    nodes: [
      { id: "urn:j:app", type: "Journey", defaultEntry: "urn:e:app", entries: [{ id: "urn:e:app", type: "JourneyEntry", state: "urn:s:frame" }], states: [{ id: "urn:s:frame", type: "CompositeState", label: "Frame", subjourneys: ["urn:j:main", "urn:j:items", "urn:j:banner"] }] },
      { id: "urn:j:main", type: "Journey", defaultEntry: "urn:e:main", entries: [{ id: "urn:e:main", type: "JourneyEntry", state: "urn:s:a" }], states: [{ id: "urn:s:a", type: "State" }, { id: "urn:s:b", type: "State" }], transitions: [{ id: "urn:t:go", type: "Transition", from: "urn:s:a", to: "urn:s:b", command: "urn:c:go" }] },
      { id: "urn:j:items", type: "Journey", defaultEntry: "urn:e:items", entries: [{ id: "urn:e:items", type: "JourneyEntry", state: "urn:s:row" }], states: [{ id: "urn:s:row", type: "State" }] },
      { id: "urn:col:items", type: "StateCollection", label: "Items", memberState: "urn:s:row" },
      { id: "urn:j:banner", type: "Journey", defaultEntry: "urn:e:banner", entries: [{ id: "urn:e:banner", type: "JourneyEntry", state: "urn:s:banner" }], states: [{ id: "urn:s:banner", type: "State" }] },
      { id: "urn:c:go", type: "Command" },
      { id: "urn:scenario:main", type: "Scenario" },
      { id: "urn:step:main", type: "Step", scenario: "urn:scenario:main", subject: "urn:s:frame" }
    ]
  }), "urn:j:app") as unknown as UjgDocument;

  // Without explicit observation of banner or items, neither is emitted and compilation does not fail on the unidentified StateCollection.
  const plan = await compileUjgJourneyPlan(doc, withSelect([{ command: "urn:c:go" }]));
  assert.deepEqual(plan.operations.filter((op) => op.kind === "state").map((op) => op.state.id), ["urn:s:a", "urn:s:b"]);
  const unobserved = plan.source!.references!.unobserved as string[];
  assert.ok(unobserved.some((line) => line.includes("urn:s:banner")));
  assert.ok(unobserved.some((line) => line.includes("urn:s:row")));

  // Explicitly observing the identified banner includes it (sorted by journey path with entered urn:s:b), while items stays omitted.
  const withBanner = await compileUjgJourneyPlan(doc, withSelect([{ command: "urn:c:go" }, { observe: "urn:s:banner" }]));
  assert.deepEqual(withBanner.operations.filter((op) => op.kind === "state").map((op) => op.state.id), ["urn:s:a", "urn:s:banner", "urn:s:b"]);
});

test("explicit observe works during an active invocation and rejects suspended, stale, and out-of-subject stays", async () => {
  const model = buildUjgModel(await loadUjgDocumentGraph(executable("account-notifications.yamlld")));
  const kernel = createKernel(model);
  const session: SessionKey = { personaId: "urn:persona:member", touchpointId: "urn:touchpoint:web" };
  const open = { entry: "urn:entry:application", session };
  const opened = kernel.open(open);
  const accountStay = stayFor(kernel, opened, session, "urn:state:account");
  const invoke = kernel.candidates(opened).find((c) => c.edge === "urn:inv:settings")!;
  const during = kernel.apply(opened, invoke);
  const inboxStay = stayFor(kernel, during, session, "urn:state:inbox");

  // Observing an operable sibling (inbox) during an active invocation is allowed (assuming the invocation closes).
  const close = kernel.candidates(during).find((c) => c.edge === "urn:t:close")!;
  const ok = replay(model, { name: "probe" }, [{
    name: "p", steps: [{ open }, { move: candidateRef(invoke), session }, { observe: inboxStay }, { move: candidateRef(close), session }]
  }], kernel);
  assert.ok(ok.instructions.some((item) => item.instruction.kind === "state" && item.instruction.vertex === "urn:state:inbox"));

  // Observing the suspended invoker source stay (accountStay) during the invocation is rejected.
  assert.throws(
    () => replay(model, { name: "probe" }, [{ name: "p", steps: [{ open }, { move: candidateRef(invoke), session }, { observe: accountStay }] }], kernel),
    unsupported(/not an active observable State/)
  );
  // Observing a stale stay (wrong vertexOccurrence) is rejected.
  assert.throws(
    () => replay(model, { name: "probe" }, [{ name: "p", steps: [{ open }, { observe: { ...accountStay, vertexOccurrence: "o9999" } }] }], kernel),
    unsupported(/not an active observable State/)
  );
  // Observing a stay outside the active Scenario subject is rejected.
  const subModel = buildUjgModel(await loadUjgDocumentGraph(withActor(observable({
    "@context": ["core", "graph", "scenario"].map(edContext),
    id: "urn:doc:scope", type: "UJGDocument",
    nodes: [
      { id: "urn:j:app", type: "Journey", defaultEntry: "urn:e:app", entries: [{ id: "urn:e:app", type: "JourneyEntry", state: "urn:s:frame" }], states: [{ id: "urn:s:frame", type: "CompositeState", label: "Frame", subjourneys: ["urn:j:a", "urn:j:b"] }] },
      { id: "urn:j:a", type: "Journey", defaultEntry: "urn:e:a", entries: [{ id: "urn:e:a", type: "JourneyEntry", state: "urn:s:a-comp" }], states: [{ id: "urn:s:a-comp", type: "CompositeState", label: "A", subjourneys: ["urn:j:a1"] }] },
      { id: "urn:j:a1", type: "Journey", defaultEntry: "urn:e:a1", entries: [{ id: "urn:e:a1", type: "JourneyEntry", state: "urn:s:a1" }], states: [{ id: "urn:s:a1", type: "State" }] },
      { id: "urn:j:b", type: "Journey", defaultEntry: "urn:e:b", entries: [{ id: "urn:e:b", type: "JourneyEntry", state: "urn:s:b" }], states: [{ id: "urn:s:b", type: "State" }] },
      { id: "urn:scenario:s", type: "Scenario" },
      { id: "urn:step:s", type: "Step", scenario: "urn:scenario:s", subject: "urn:s:a-comp" }
    ]
  }), "urn:j:app") as unknown as UjgDocument));
  const subKernel = createKernel(subModel);
  const subAuth = scenarioAuthority(subModel);
  const subOpen = subKernel.open({ entry: "urn:e:app" });
  const outside = stayFor(subKernel, subOpen, tester, "urn:s:b");
  const prov = { scenarioId: "urn:scenario:s", phaseId: "urn:scenario:s", scenarioPath: ["urn:step:s"], stepId: "urn:step:s", effectiveConditions: [] };
  assert.throws(
    () => replay(subModel, { name: "scenario" }, [{ name: "urn:scenario:s", steps: [{ open: { entry: "urn:e:app", session: tester }, provenance: prov }, { observe: outside }] }], subKernel, subAuth),
    unsupported(/outside the active Scenario subject/)
  );
  // `observableLeaves` excludes suspended account while settings is active.
  assert.ok(!observableLeaves(during).some((leaf) => leaf.vertex === "urn:state:account"));
});

test("awaitsMember checks direct and enclosing StateCollections up to an InvokingTransition boundary", async () => {
  const model = buildUjgModel(await loadUjgDocumentGraph(executable("files-menu.yamlld")));
  const stateInstruction = (vertex: string, scope: Extract<Instruction, { kind: "state" }>["scope"], member?: string): Instruction => ({
    kind: "state", vertex, vertexOccurrence: "o1", scope, ...(member === undefined ? {} : { member })
  });
  const filesScope = [{ journey: "urn:j:app" }, { journey: "urn:j:files", via: "urn:s:frame" }];
  // Ordinary leaf inside an unidentified enclosing StateCollection (`urn:s:row`) awaits member identification.
  const nestedUnidentified = stateInstruction("urn:s:file-item", [...filesScope, { journey: "urn:j:file", via: "urn:s:row" }]);
  assert.equal(awaitsMember(model.graph, nestedUnidentified), true);
  // Once the enclosing `urn:s:row` is identified, `awaitsMember` is false.
  const nestedIdentified = stateInstruction("urn:s:file-item", [filesScope[0]!, { ...filesScope[1]!, member: { collection: "urn:collection:files", key: "notes" } }, { journey: "urn:j:file", via: "urn:s:row" }]);
  assert.equal(awaitsMember(model.graph, nestedIdentified), false);
  // Across an InvokingTransition (`urn:t:rename`), `startOf` stops before the unidentified enclosing collection.
  const invoked = stateInstruction("urn:s:form", [...filesScope, { journey: "urn:j:file", via: "urn:s:row" }, { journey: "urn:j:rename", via: "urn:t:rename" }]);
  assert.equal(awaitsMember(model.graph, invoked), false);
});

test("explicit completion: active-invocation opt-in vs default, required continuations, and multi-session obligations", async () => {
  const dialogUrl = executable("dialog.yamlld");
  // Default rejects ending inside an open invocation.
  await assert.rejects(
    compileUjgJourneyPlan(dialogUrl, withSelect([{ command: "urn:command:share" }])),
    unsupported(/unfinished invocation urn:inv:open-share/)
  );
  // Opt-in `allow-active-invocations` permits an open-dialog inspection experience and records `activeInvocations`.
  const openDialog = await compileUjgJourneyPlan(dialogUrl, {
    resolver: { use: "scenario", options: { select: [{ command: "urn:command:share" }], completion: "allow-active-invocations" } }
  });
  assert.deepEqual(openDialog.operations.filter((op) => op.kind === "state").map((op) => op.state.id), ["urn:state:page", "urn:state:dialog"]);
  assert.ok((openDialog.source!.references!.activeInvocations as string[]).some((line) => line.includes("urn:inv:open-share")));

  // Pending required exit continuation is STILL rejected even under `allow-active-invocations`.
  const contModel = buildUjgModel(await loadUjgDocumentGraph(executable("continuation.yamlld")));
  const contKernel = createKernel(contModel);
  const ann: SessionKey = { personaId: "urn:p:ann", touchpointId: "urn:tp:web" };
  const opened = contKernel.open({ entry: "urn:e:app" });
  const go = contKernel.candidates(opened).find((c) => c.edge === "urn:t:go")!;
  assert.throws(
    () => replay(contModel, { name: "probe" }, [{ name: "p", steps: [{ open: { entry: "urn:e:app", session: ann } }, { move: candidateRef(go), session: ann }] }], contKernel, undefined, "allow-active-invocations"),
    unsupported(/ends before the required exit continuation urn:t:to-wizard/)
  );

  // Multi-session: active invocation or pending required continuation in session A blocks completion of session B under default;
  // allow-active-invocations records session A's active invocation when session B has nothing required pending.
  const multiModel = modelWith({
    graph: graphOf({
      a: { entries: { ea: "sa" }, states: { sa: { inv: { kind: "invoking", toEntry: "ed" } } } },
      d: { entries: { ed: "sd" }, states: { sd: {} }, exits: ["xd"], transitions: { close: { from: "sd", to: "xd" } } },
      b: { entries: { eb: "sb" }, states: { sb: {} } }
    }),
    surface: {
      personas: new Map([["pa", { id: "pa", touchpoints: ["ta"] }], ["pb", { id: "pb", touchpoints: ["tb"] }]]),
      touchpoints: new Map([["ta", { id: "ta", journeys: ["a"] }], ["tb", { id: "tb", journeys: ["b"] }]])
    }
  });
  const mk = createKernel(multiModel);
  const sa: SessionKey = { personaId: "pa", touchpointId: "ta" };
  const sb: SessionKey = { personaId: "pb", touchpointId: "tb" };
  const inv = mk.candidates(mk.open({ entry: "ea" }))[0]!;
  const steps: ProposedStep[] = [{ open: { entry: "eb", session: sb } }, { open: { entry: "ea", session: sa } }, { move: candidateRef(inv), session: sa }];
  assert.throws(() => replay(multiModel, { name: "probe" }, [{ name: "m", steps }], mk, undefined, "reject-active-invocations"), unsupported(/while invocation inv .* is active in pa ta/));
  const allowed = replay(multiModel, { name: "probe" }, [{ name: "m", steps }], mk, undefined, "allow-active-invocations");
  assert.ok((allowed.evidence.activeInvocations as string[]).some((line) => line.startsWith("pa ta: invocation inv")));

  // Multi-session Scenario incomplete Steps are rejected even under `allow-active-invocations`.
  const handoffModel = buildUjgModel(await loadUjgDocumentGraph(executable("alice-bob-alice.yamlld")));
  const handoffAuth = scenarioAuthority(handoffModel, "urn:scenario:handover");
  const alice: SessionKey = { personaId: "urn:p:alice", touchpointId: "urn:tp:alice" };
  const step0 = handoffAuth.steps[0]!;
  assert.throws(
    () => replay(handoffModel, { name: "scenario" }, [{
      name: "urn:scenario:handover",
      steps: [{ open: { entry: "urn:e:alice", session: alice }, provenance: stepProvenance(step0) }]
    }], undefined, handoffAuth, "allow-active-invocations"),
    unsupported(/ends after 1 of 3 expanded Scenario Steps/)
  );
});

test("explicit observation preserves retention checks on website alongside CheckProvider anchoring", async () => {
  const plan = await compileUjgJourneyPlan(executable("website.yamlld"), withSelect([
    { observe: "urn:state:overview" },
    websiteSelect[0],
    { observe: "urn:state:navigation" },
    websiteSelect[1],
    { observe: "urn:state:navigation" }
  ]));
  assert.deepEqual(
    plan.operations.filter((op) => op.kind === "state").map((op) => op.state.id),
    ["urn:state:overview", "urn:state:navigation", "urn:state:category", "urn:state:navigation", "urn:state:sent", "urn:state:navigation"]
  );
  assert.equal("unobserved" in (plan.source!.references ?? {}), false);
});
