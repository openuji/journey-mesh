import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import type { JourneyPlan, JourneyPlanOperation } from "@journey-mesh/execution-model";

import { compileUjgJourneyPlan, loadUjgDocumentGraph, resolveUjgJourneyPath, UjgCompileError, type CompileUjgJourneyPlanOptions, type UjgDocument } from "../src/index.js";
import { buildUjgModel } from "../src/versions/ed/build.js";
import { createKernel } from "../src/planner/kernel.js";
import { replay } from "../src/planner/replay.js";
import type { PathProposal, SessionKey } from "../src/planner/resolver.js";
import { readUjgText } from "../src/text.js";
import { exampleDocument } from "./ed-fixtures.js";
import { refAt } from "./support/graph.js";
import { followEdges, headerPage, website } from "./support/resolvers.js";

type Json = Record<string, unknown>;
type Document = Json & { nodes: Json[] };
const executable = new URL("./fixtures/ed/executable/", import.meta.url);
const read = async (name: string) => readUjgText(await readFile(new URL(name, executable), "utf8")) as Document;
const compile = (name: string, options: CompileUjgJourneyPlanOptions = {}) => compileUjgJourneyPlan(new URL(name, executable), options);
const compileDocument = (document: Document, options: CompileUjgJourneyPlanOptions = {}) => compileUjgJourneyPlan(document as unknown as UjgDocument, options);
const rejects = (promise: Promise<unknown>, code: string, message: RegExp) =>
  assert.rejects(promise, (error: unknown) => error instanceof UjgCompileError && error.code === code && message.test(error.message));
const refs = (operation: JourneyPlanOperation) => operation.source!.references!;
const openings = (plan: JourneyPlan) => plan.operations.filter((operation) => operation.opensEntry).map((operation) => operation.sequence);
const reuse = "https://example.com/ujg/scenario/reuse#";

function find(value: unknown, id: string): Json {
  if (Array.isArray(value)) return value.map((item) => find(item, id)).find(Boolean)!;
  if (!value || typeof value !== "object") return undefined as never;
  const node = value as Json;
  return node.id === id ? node : Object.values(node).map((item) => find(item, id)).find(Boolean)!;
}

test("spec example 01: the second Step needs independent re-entry of the same session, an arrival error (D4)", async () => {
  await rejects(compile("example-01.yamlld"), "unsupported-feature", /#enter-payment: \S+#payment is not current in the session of \S+#shopper on \S+#web; entering it again independently is not supported$/);
});

test("spec example 04 as written: billing reuses the experienced address form, a retained-occurrence error", async () => {
  await rejects(compile("example-04.yamlld"), "unsupported-feature", /#billing-address > \S+#enter-address: \S+#address-form is a retained occurrence already experienced/);
});

test("example 04 used twice arrives by continuation at a new occurrence, with distinct paths and operation ids", async () => {
  const plan = await compile("example-04-reuse.yamlld");
  const paths = [...new Set(plan.operations.map((operation) => JSON.stringify(refs(operation).scenarioPath)))];
  assert.deepEqual(paths, [JSON.stringify([`${reuse}shipping-address`, `${reuse}enter-address`]), JSON.stringify([`${reuse}billing-address`, `${reuse}enter-address`])]);
  assert.deepEqual(plan.operations.map((operation) => operation.kind[0]).join(""), "stcstcs");
  assert.equal(new Set(plan.operations.map((operation) => operation.id)).size, plan.operations.length);
  assert.deepEqual(openings(plan), [0]);
  const second = plan.operations.filter((operation) => (refs(operation).scenarioPath as string[])[0] === `${reuse}billing-address`);
  assert.notEqual(refs(second[0]).occurrenceId, refs(plan.operations[0]).occurrenceId);
  assert.deepEqual(refs(second[0]).effectiveConditions, [`${reuse}address-editable`, `${reuse}billing-required`]);
  assert.ok(plan.operations.every((operation) => refs(operation).scenarioId === `${reuse}address` && refs(operation).phaseId === `${reuse}address`),
    "the Scenario that directly contains the Step, repeated as phaseId (D3)");
  assert.ok(plan.operations.every((operation) => refs(operation).proposal === `${reuse}checkout`), "the selected root Scenario names the proposal");
});

test("a continuation into a non-default bound entry starts there, keeps its binding and opens nothing", async () => {
  const plan = await compile("continuation.yamlld");
  const wizard = plan.operations.filter((operation) => refs(operation).stepId === "urn:step:wizard");
  assert.deepEqual(wizard.map((operation) => operation.source!.references!.graphNodeId), ["urn:s:step-two", "urn:t:finish", "urn:s:done"]);
  assert.ok(wizard.every((operation) => operation.entry.id === "urn:e:step-two" && operation.entryBinding?.id === "urn:e:step-two-entry-binding" && operation.opensEntry === false));
  assert.deepEqual(openings(plan), [0]);
  assert.deepEqual([plan.operations[0].entry.id, plan.operations[0].entryOpening?.entry.id], ["urn:e:home", "urn:e:app"]);
  const continuation = plan.operations.find((operation) => operation.kind === "control-flow");
  assert.ok(continuation?.kind === "control-flow");
  assert.deepEqual([continuation.transition.id, continuation.fromExit?.id, continuation.toEntry?.id], ["urn:t:to-wizard", "urn:x:go", "urn:e:step-two"]);
  assert.deepEqual([continuation.transition.fromExitRef, continuation.transition.toEntryRef], ["urn:x:go", "urn:e:step-two"]);
});

test("two actors in one Scenario each enter independently and open once", async () => {
  const plan = await compile("alice-bob-alice.yamlld", { journeyId: "urn:scenario:two-actors" });
  assert.deepEqual(openings(plan).map((index) => plan.operations[index].actorId), ["urn:p:alice", "urn:p:bob"]);
  assert.ok(openings(plan).every((index) => plan.operations[index].entryOpening?.entryBinding.value.endsWith(".home")));
});

test("Alice, Bob, Alice: Alice's session survives Bob's Step and her return arrives by continuation", async () => {
  const plan = await compile("alice-bob-alice.yamlld", { journeyId: "urn:scenario:handover" });
  assert.deepEqual(plan.operations.map((operation) => `${refs(operation).stepId} ${operation.kind}`), [
    "urn:step:alice-1 state", "urn:step:alice-1 transition", "urn:step:alice-1 control-flow", "urn:step:alice-1 state",
    "urn:step:bob-1 state", "urn:step:bob-1 transition", "urn:step:bob-1 control-flow", "urn:step:bob-1 state",
    "urn:step:alice-2 state", "urn:step:alice-2 transition", "urn:step:alice-2 state"
  ]);
  assert.deepEqual(openings(plan).map((index) => plan.operations[index].actorId), ["urn:p:alice", "urn:p:bob"]);
  assert.ok(plan.operations.filter((operation) => refs(operation).stepId === "urn:step:alice-2").every((operation) => operation.opensEntry === false));
  const bob = plan.operations.filter((operation) => operation.actorId === "urn:p:bob");
  assert.ok(bob.every((operation) => refs(operation).stepId === "urn:step:bob-1"));
  assert.equal(refs(plan.operations[8]).occurrenceId, refs(plan.operations[3]).occurrenceId);
});

test("a bound frame opens once; each observation keeps its own entry; without the frame binding the opening is not chosen", async () => {
  const plan = await compile("frame.yamlld");
  assert.deepEqual(plan.operations.map((operation) => [operation.entry.id, operation.entryBinding?.id, operation.opensEntry, operation.entryOpening?.entry.id]), [
    ["urn:e:left", "urn:e:left-entry-binding", true, "urn:e:frame"],
    ["urn:e:right", "urn:e:right-entry-binding", false, undefined]
  ]);
  const document = await read("frame.yamlld");
  document.nodes = document.nodes.filter((node) => node.id !== "urn:e:frame-entry-binding");
  await rejects(compileDocument(document), "unsupported-feature", /urn:s:page has several children with EntryBindings \(urn:e:left, urn:e:right\) and no bound frame entry/);
});

test("a header offering two navigations is a branch the default leaves to a custom resolver", async () => {
  await rejects(compile("header.yamlld"), "unsupported-feature", /Unresolved branch at urn:journey:header \(o\d+\): urn:ct:open-category, urn:ct:open-overview; a custom resolver can choose$/);
});

test("a custom resolver selects a category from the sticky header: source-specific materialization, retained header and footer", async () => {
  const plan = await compile("header.yamlld", followEdges(headerPage, ["urn:ct:open-category"]));
  assert.deepEqual(plan.operations.map((operation) => `${operation.kind} ${refs(operation).graphNodeId}`), [
    "state urn:state:overview", "state urn:state:footer", "state urn:state:header",
    "transition urn:ct:open-category",
    "state urn:state:category", "state urn:state:footer", "state urn:state:header"
  ]);
  const move = plan.operations[3];
  assert.ok(move.kind === "transition" && move.interaction.kind === "input");
  assert.deepEqual(move.interaction.materializations.map((item) => item.id), ["urn:material:from-header"]);
  assert.deepEqual([move.from.id, move.to.id, move.entry.id], ["urn:state:header", "urn:state:category", "urn:entry:header"]);
  assert.equal(refs(plan.operations[5]).occurrenceId, refs(plan.operations[1]).occurrenceId);
  assert.equal(refs(plan.operations[6]).occurrenceId, refs(plan.operations[2]).occurrenceId);
  assert.equal((plan.source!.references!.unverifiedRetention as string[]).length, 2);
  assert.ok(plan.operations.every((operation) => refs(operation).resolver === "path" && refs(operation).resolverPolicies === undefined));
});

test("the default Scenario resolver opens a category from the retained Header and submits its form, with no configuration", async () => {
  const plan = await compile("website.yamlld");
  assert.deepEqual(plan.operations.map((operation) => `${operation.kind} ${refs(operation).graphNodeId}`), [
    "state urn:state:overview", "state urn:state:navigation",
    "transition urn:ct:open-category",
    "state urn:state:category", "state urn:state:navigation",
    "transition urn:t:submit",
    "state urn:state:sent", "state urn:state:navigation"
  ]);
  assert.deepEqual(openings(plan), [0]);
  const header = plan.operations.filter((operation) => refs(operation).graphNodeId === "urn:state:navigation").map((operation) => refs(operation).occurrenceId);
  assert.equal(new Set(header).size, 1);
  assert.deepEqual(plan.source!.references!.notSelected, ["urn:step:submit-category-form: urn:ct:open-category at urn:journey:website / urn:journey:header: urn:state:navigation decided earlier in this Step"]);
  assert.deepEqual(plan.source!.references!.endpoints, ["urn:step:submit-category-form: quiescent"]);
});

test("an independent entry without an EntryBinding opens nothing and still compiles", async () => {
  const plan = await compile("minimal.yamlld");
  assert.ok(plan.operations.length > 0 && plan.operations.every((operation) => operation.opensEntry === false && !operation.entryOpening));
});

test("Scenario selection errors (D1, D2)", async () => {
  await rejects(compile("continuation.yamlld", { journeyId: "urn:j:app" }), "unsupported-feature", /^unsupported-feature: select a Scenario; urn:j:app is a Journey$/);
  await rejects(compile("continuation.yamlld", { journeyId: "urn:s:start" }), "unsupported-feature", /select a Scenario; urn:s:start is not a Scenario$/);
  await rejects(compile("alice-bob-alice.yamlld"), "unsupported-feature", /select a Scenario; root Scenarios have no defined order$/);
  const none = await read("continuation.yamlld");
  none.nodes = none.nodes.filter((node) => node.type !== "Scenario" && node.type !== "Step");
  await rejects(compileDocument(none), "unsupported-feature", /document declares no Scenario$/);
});

test("arrival errors: a subject reached only by movement, and a subject without an assignment", async () => {
  const late = await read("continuation.yamlld");
  late.nodes = late.nodes.filter((node) => node.id !== "urn:step:start");
  delete find(late, "urn:step:wizard").previous;
  await rejects(compileDocument(late), "unsupported-feature", /urn:s:wizard is not the State of any JourneyEntry of urn:j:app; it is reached only by movement/);
  const unassigned = await read("continuation.yamlld");
  unassigned.nodes = unassigned.nodes.filter((node) => node.type !== "Persona");
  await rejects(compileDocument(unassigned), "unsupported-feature", /^unsupported-feature: No persona\/touchpoint assignment for urn:s:start$/);
});

test("branch policy: an unresolved branch fails with its Step; a custom resolver chooses one of its alternatives", async () => {
  const document = await read("continuation.yamlld");
  (find(document, "urn:j:wizard").transitions as Json[]).push({ id: "urn:t:skip", type: "Transition", from: "urn:s:step-two", to: "urn:s:done", command: "urn:c:finish" });
  document.nodes.push(
    { id: "urn:m:skip", type: "TransitionMaterialization", materializationTransition: "urn:t:skip", materializationModality: "ujgobservability:keyboard", materializationSteps: ["urn:m:skip:a"] },
    { id: "urn:m:skip:a", type: "ActivationStep", stepLocator: "urn:c:finish-locator" }
  );
  await rejects(compileDocument(document), "unsupported-feature", /Unresolved branch at urn:j:wizard \(o\d+\): urn:t:finish, urn:t:skip; a custom resolver can choose/);
  const session = { personaId: "urn:p:ann", touchpointId: "urn:tp:web" };
  const chosen = await compileDocument(document, followEdges({ entry: "urn:e:app", session }, ["urn:t:go", "urn:t:to-wizard", "urn:t:skip"]));
  assert.deepEqual(chosen.operations.filter((operation) => operation.kind !== "state").map((operation) => refs(operation).graphNodeId), ["urn:t:go", "urn:t:to-wizard", "urn:t:skip"]);
});

test("replay rejects an illegal move or an untaken required continuation, naming the resolver", async () => {
  const model = buildUjgModel(await loadUjgDocumentGraph(new URL("continuation.yamlld", executable)));
  const session: SessionKey = { personaId: "urn:p:ann", touchpointId: "urn:tp:web" };
  const proposal = (steps: PathProposal["steps"]): PathProposal[] => [{ name: "custom-path", steps }];
  const open = { open: { entry: "urn:e:app", session } } as const;
  const opened = createKernel(model).open(open.open);
  const going = { move: refAt(opened, "o3", { rule: "transition", edge: "urn:t:go" }), session };
  assert.throws(() => replay(model, { name: "probe" }, proposal([open, { move: refAt(opened, "o3", { rule: "transition", edge: "urn:t:finish" }), session }])),
    /unsupported-feature: Resolver probe proposal custom-path: urn:t:finish at o3 is not a current supported candidate in urn:p:ann urn:tp:web$/);
  assert.throws(() => replay(model, { name: "probe" }, proposal([open, going])),
    /Resolver probe proposal custom-path: ends before the required exit continuation urn:t:to-wizard/);
  assert.throws(() => replay(model, { name: "probe" }, proposal([{ open: { entry: "urn:e:app", session: { personaId: "urn:p:bob", touchpointId: "urn:tp:web" } } }])),
    /opens urn:e:app for urn:p:bob urn:tp:web, but it is assigned to urn:p:ann urn:tp:web/);
  const replayed = replay(model, { name: "probe" }, proposal([open, going, { move: refAt(opened, "o1", { rule: "exit-continuation", edge: "urn:t:to-wizard", child: "o3", toEntry: "urn:e:step-two" }), session }]));
  assert.deepEqual(replayed.instructions.map((item) => item.instruction.kind), ["state", "transition", "control-flow", "state"]);
});

test("permuting nodes, subjourneys and Conditions leaves the plan unchanged", async () => {
  const shuffle = (document: Document): Document => {
    const copy = structuredClone(document);
    copy.nodes.reverse();
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) return value.forEach(visit);
      if (!value || typeof value !== "object") return;
      const node = value as Json;
      for (const key of ["subjourneys", "conditions", "states", "transitions", "entries"]) if (Array.isArray(node[key])) (node[key] as unknown[]).reverse();
      Object.values(node).forEach(visit);
    };
    visit(copy.nodes);
    return copy;
  };
  for (const [name, options] of [["example-04-reuse.yamlld", {}], ["alice-bob-alice.yamlld", { journeyId: "urn:scenario:handover" }], ["header.yamlld", followEdges(headerPage, ["urn:ct:open-category"])], ["website.yamlld", {}]] as const) {
    const document = await read(name);
    const relative = new URL(name, executable);
    const base = { ...options, documentUrl: relative };
    assert.deepEqual(await compileDocument(shuffle(document), base), await compileDocument(document, base), name);
  }
  const filesharing = exampleDocument("nextcloud-filesharing/ujg/filesharing.ujg.yamlld");
  const document = readUjgText(await readFile(filesharing, "utf8")) as Document;
  assert.deepEqual(await resolveUjgJourneyPath(shuffle(document) as unknown as UjgDocument), await resolveUjgJourneyPath(document as unknown as UjgDocument));
});
