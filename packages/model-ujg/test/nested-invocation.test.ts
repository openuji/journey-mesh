// Nested invocation: a Journey invoked from inside an invoked one keeps every outer invocation active, and each completes
// by reaching its own JourneyExit, returning to the exact stay that invoked it. An OutgoingTransition from inside them
// cancels all of them. Expected configurations are stated here.
import assert from "node:assert/strict";
import test from "node:test";

import type { OpenRef } from "../src/extension.js";
import { type Configuration, withJourney } from "../src/graph/configuration.js";
import { observableLeaves } from "../src/graph/invocation.js";
import { activateRoot, removeJourney } from "../src/graph/scope.js";
import { createKernel } from "../src/planner/kernel.js";
import { checkpoint, resolveMove } from "../src/planner/walk.js";
import { compileUjgJourneyPlan, loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "../src/index.js";
import { buildUjgModel } from "../src/versions/ed/build.js";
import { replay } from "../src/planner/replay.js";
import { candidateRef, type ProposedStep } from "../src/extension.js";
import { occurrenceOnce } from "../src/planner/resolvers/scenario/progression.js";
import { walk, type WalkPolicies } from "../src/planner/resolvers/scenario/resolve.js";
import { roundRobin } from "../src/planner/resolvers/scenario/scheduling.js";
import { edContext, find } from "./ed-fixtures.js";
import { departsWhole, driving, movements, occurrenceOf, occurrencesOf, rejected, shape, verified } from "./support/configurations.js";
import { activationFrom, observable, performedWith, readFixture, tester, withActor, type JsonDocument } from "./support/observable.js";
import { followEdges } from "./support/resolvers.js";

const fixture = new URL("./fixtures/ed/semantics/nested-invocation.yamlld", import.meta.url);
const model = buildUjgModel(await loadUjgDocumentGraph(fixture));
const kernel = createKernel(model);
const { offered, permitted, take, reach } = driving(kernel);
const defaults: WalkPolicies = { progression: occurrenceOnce, scheduling: roundRobin };

const account: OpenRef = { entry: "urn:e:account" };
const framed: OpenRef = { entry: "urn:e:framed" };
const unsupported = (message: RegExp) => (error: unknown) =>
  error instanceof UjgCompileError && error.code === "unsupported-feature" && message.test(error.message);
/** The one denial of `edge`, which a suspended or retained stay may offer from outside the innermost scope. */
const denial = (configuration: Configuration, edge: string) => kernel.denialFor(configuration, offered(configuration, edge)[0]!)?.kind;
/** Takes `edge`, returning what it did to the configuration. */
function resolved(before: Configuration, edge: string) {
  const candidate = permitted(before, edge);
  return resolveMove(model, candidate, before, kernel.apply(before, candidate));
}

test("an inner invocation returns to the stay that invoked it while the outer one stays active, then completes in turn", () => {
  const opened = kernel.open(account);
  const settingsOpen = take(opened, "urn:inv:settings");
  const confirming = take(settingsOpen, "urn:inv:confirm");
  assert.deepEqual(shape(confirming), [
    "urn:j:account urn:s:account active root",
    "urn:j:confirmation urn:s:confirm active root by urn:inv:confirm",
    "urn:j:settings urn:s:general active root by urn:inv:settings"
  ]);
  const [owner, settings, confirmation] = ["urn:j:account", "urn:j:settings", "urn:j:confirmation"].map((journey) => occurrenceOf(confirming, journey));
  assert.deepEqual(confirmation!.invokedFrom, { edge: "urn:inv:confirm", source: settings!.vertexOccurrence });
  assert.equal(settings, occurrenceOf(settingsOpen, "urn:j:settings"));
  assert.equal(kernel.completionBlocker(confirming)?.description, `invocation urn:inv:confirm (${confirmation!.id})`);

  const accepted = resolved(confirming, "urn:t:accept");
  assert.deepEqual(accepted.invocationReturn, { edge: "urn:inv:confirm", source: settings!.vertexOccurrence, exit: "urn:x:confirmed" });
  assert.deepEqual([accepted.after.journeys, accepted.removed, accepted.entered], [settingsOpen.journeys, [confirmation!.id], []]);
  assert.equal(kernel.completionBlocker(accepted.after)?.description, `invocation urn:inv:settings (${settings!.id})`);
  assert.deepEqual(checkpoint(accepted.after, 0, observableLeaves(accepted.after), confirming).observations.map((item) => [item.vertex, item.continuity]),
    [["urn:s:general", "retained"]]);

  const saved = resolved(accepted.after, "urn:t:save");
  assert.deepEqual(saved.invocationReturn, { edge: "urn:inv:settings", source: owner!.vertexOccurrence, exit: "urn:x:saved" });
  assert.deepEqual(saved.after.journeys, opened.journeys);
  assert.equal(kernel.completionBlocker(saved.after), undefined);
});

test("one Journey and State invoke at any depth, and each occurrence returns to its own invoker's stay", () => {
  // Deeper than the CompositeState activation bound: invocation has no level limit of its own.
  const depth = 40;
  const stays = [reach(account, "urn:inv:settings", "urn:inv:confirm")];
  for (let level = 0; level < depth; level++) stays.push(take(stays.at(-1)!, "urn:inv:again"));
  const deepest = stays.at(-1)!;
  const confirmations = occurrencesOf(deepest, "urn:j:confirmation");
  assert.equal(confirmations.length, depth + 1);
  assert.equal(new Set(confirmations.flatMap((item) => [item.id, item.vertexOccurrence])).size, (depth + 1) * 2);
  assert.ok(confirmations.slice(1).every((item, index) => item.invokedFrom!.source === confirmations[index]!.vertexOccurrence));
  assert.deepEqual([...new Set(kernel.candidates(deepest).map((item) => item.source))], [confirmations.at(-1)!.id]);

  let configuration = deepest;
  for (const expected of stays.slice(0, -1).reverse()) {
    const accepted = resolved(configuration, "urn:t:accept");
    assert.equal(accepted.invocationReturn?.source, occurrencesOf(accepted.after, "urn:j:confirmation").at(-1)!.vertexOccurrence);
    assert.deepEqual(accepted.after.journeys, expected.journeys);
    configuration = accepted.after;
  }
});

test("invocation from a CompositeState suspends and retains at every level, and leaves the siblings at every level available", () => {
  const opened = kernel.open(framed);
  const nested = ["urn:inv:settings", "urn:t:panels", "urn:inv:ask"].reduce(take, opened);
  const suspended = ["urn:j:member", "urn:j:editor"].map((journey) => occurrenceOf(nested, journey).vertexOccurrence);
  assert.deepEqual(kernel.candidates(nested).filter((item) => suspended.includes(item.from.vertexOccurrence)), []);
  assert.deepEqual(["urn:t:leave-frame", "urn:t:panels-close"].map((edge) => denial(nested, edge)), ["constraint", "constraint"]);
  // Status sits around the outer invocation, Reviewer around the inner one.
  assert.deepEqual(kernel.permittedMoves(nested).map((item) => item.edge), ["urn:t:status", "urn:t:read", "urn:t:answer"]);
  // Cancellation initiated outside the active invocations stays unsupported.
  assert.match(offered(nested, "urn:out:signed-out")[0]!.reason!, /^leaving suspended source o\d+ while invocation urn:inv:settings \(o\d+\) is active is not supported$/);

  const editor = occurrenceOf(nested, "urn:j:editor");
  const answered = resolved(nested, "urn:t:answer");
  assert.deepEqual(answered.invocationReturn, { edge: "urn:inv:ask", source: editor.vertexOccurrence, exit: "urn:x:confirmed" });
  assert.equal(answered.after.journeys.get(editor.id), editor);
  assert.match(kernel.completionBlocker(answered.after)!.description, /^invocation urn:inv:settings /);
  assert.equal(denial(answered.after, "urn:t:status"), undefined);

  // The other Panels child completes Settings through its required exit continuation.
  const reviewed = ["urn:t:read", "urn:t:reviewed"].reduce(take, answered.after);
  assert.deepEqual(kernel.permittedMoves(reviewed).map((item) => item.edge), ["urn:t:panels-done"]);
  assert.equal(kernel.completionBlocker(reviewed)?.kind, "required");
  const done = resolved(reviewed, "urn:t:panels-done");
  assert.deepEqual(done.invocationReturn, { edge: "urn:inv:settings", source: occurrenceOf(opened, "urn:j:member").vertexOccurrence, exit: "urn:x:saved" });
  assert.deepEqual([done.after.journeys, done.after.composites], [opened.journeys, opened.composites]);
});

test("a child's exit inside the innermost invocation completes nothing and reaches no suspended Journey", () => {
  const before = reach(account, "urn:inv:settings", "urn:inv:confirm", "urn:t:steps");
  const stepDone = permitted(before, "urn:t:step-done");
  const written = ["urn:j:confirmation", "urn:j:link", "urn:j:step"].map((journey) => occurrenceOf(before, journey).id);
  assert.deepEqual([...kernel.footprint(before, stepDone).writes].sort(), written.sort());

  const pending = resolved(before, "urn:t:step-done");
  assert.equal(pending.invocationReturn, undefined);
  assert.deepEqual(kernel.permittedMoves(pending.after).map((item) => item.edge), ["urn:t:steps-done"]);
  const done = resolved(pending.after, "urn:t:steps-done");
  assert.equal(done.invocationReturn?.edge, "urn:inv:confirm");
  assert.deepEqual(shape(done.after), ["urn:j:account urn:s:account active root", "urn:j:settings urn:s:general active root by urn:inv:settings"]);
});

test("the Scenario walk goes through a nested invocation and both returns", () => {
  const start = kernel.open({ entry: "urn:e:review-account" });
  const walked = walk(model, start, occurrenceOf(start, "urn:j:account").id, defaults);
  assert.deepEqual(walked.moves.map((move) => move.candidate.edge),
    ["urn:inv:review", "urn:inv:ask", "urn:t:answer", "urn:t:read", "urn:t:reviewed", "urn:t:review-done"]);
  assert.equal(walked.endpoint, "quiescent");
  assert.deepEqual(walked.configuration.journeys, start.journeys);
  const returns = walked.moves.flatMap((move, index) =>
    resolveMove(model, move.candidate, move.before, walked.moves[index + 1]?.before ?? walked.configuration).invocationReturn?.edge ?? []);
  assert.deepEqual(returns, ["urn:inv:ask", "urn:inv:review"]);
});

test("a Journey that keeps invoking itself is bounded by the walk's move budget, not by a nesting limit", async () => {
  const loop = buildUjgModel(await loadUjgDocumentGraph({
    "@context": ["core", "graph"].map(edContext), id: "urn:loop", type: "UJGDocument",
    nodes: [
      {
        id: "urn:j:loop", type: "Journey", entries: [{ id: "urn:e:loop", type: "JourneyEntry", state: "urn:s:loop" }],
        states: [{ id: "urn:s:loop", type: "State", toEntryTransitions: [{ id: "urn:inv:loop", type: "InvokingTransition", toEntry: "urn:e:loop", command: "urn:c:go" }] }],
        exits: [{ id: "urn:x:loop", type: "JourneyExit" }]
      },
      { id: "urn:c:go", type: "Command" }
    ]
  } as unknown as UjgDocument));
  const start = createKernel(loop).open({ entry: "urn:e:loop" });
  assert.throws(() => walk(loop, start, occurrenceOf(start, "urn:j:loop").id, defaults, 8), unsupported(/Walk of urn:j:loop exceeds 8 moves/));
});

/** The fixture with an actor and, for the Account and Confirmation entries, EntryBindings. */
async function compilable() {
  const document = withActor(observable(await readFixture(fixture)), "urn:j:account");
  document["@context"].push(edContext("entry-binding"));
  for (const entry of ["urn:e:account", "urn:e:confirm", "urn:e:framed"]) document.nodes.push({ id: `${entry}#binding`, type: "EntryBinding", entry, bindingValue: entry });
  return document as JsonDocument & UjgDocument;
}

test("replay and lowering perform a nested invocation: one opening, and each return observes the earlier occurrence", async () => {
  const plan = await compileUjgJourneyPlan(await compilable(),
    followEdges({ entry: "urn:e:account", session: tester }, ["urn:inv:settings", "urn:inv:confirm", "urn:t:accept", "urn:t:save"]));
  assert.deepEqual(plan.operations.map((operation) => [operation.source!.references!.graphNodeId, operation.opensEntry ?? false]), [
    ["urn:s:account", true], ["urn:inv:settings", false], ["urn:s:general", false], ["urn:inv:confirm", false], ["urn:s:confirm", false],
    ["urn:t:accept", false], ["urn:s:general", false], ["urn:t:save", false], ["urn:s:account", false]
  ]);
  const occurrence = (index: number) => plan.operations[index]!.source!.references!.occurrenceId;
  assert.deepEqual([occurrence(6), occurrence(8)], [occurrence(2), occurrence(0)]);
  assert.deepEqual((plan.source!.references!.unverifiedRetention as string[]).map((item) => item.split(" at checkpoint")[0]),
    [`urn:j:settings at urn:s:general (${occurrence(2)})`, `urn:j:account at urn:s:account (${occurrence(0)})`]);
});

test("replay accepts available sibling work during nested invocations and refuses retained parent moves, ending or arriving while active", async () => {
  const replayed = buildUjgModel(await loadUjgDocumentGraph(await compilable()));
  const performing = createKernel(replayed);
  const open = { open: { entry: "urn:e:framed", session: tester } } as const;
  const steps: ProposedStep[] = [open];
  let configuration = performing.open(open.open);
  for (const edge of ["urn:inv:settings", "urn:t:panels", "urn:inv:ask"]) {
    const candidate = driving(performing).permitted(configuration, edge);
    steps.push({ move: candidateRef(candidate), session: tester });
    configuration = performing.apply(configuration, candidate);
  }
  const probe = (...next: ProposedStep[]) => () => replay(replayed, { name: "probe" }, [{ name: "custom", steps: [...steps, ...next] }]);
  const moving = (edge: string) => probe({ move: candidateRef(driving(performing).offered(configuration, edge)[0]!), session: tester });

  assert.throws(moving("urn:t:status"), unsupported(/ends while invocation urn:inv:ask \(o\d+\) is active/));
  assert.throws(moving("urn:t:leave-frame"), unsupported(/urn:t:leave-frame at o\d+ is proposed while invocation urn:inv:settings \(o\d+\) is active/));
  assert.throws(probe(), unsupported(/ends while invocation urn:inv:ask \(o\d+\) is active/));
  assert.throws(probe({ arrive: { session: tester, subject: "urn:s:frame" } }), unsupported(/arrives at urn:s:frame while invocation urn:inv:ask \(o\d+\) is active/));
});

test("integrity verification rejects a premature or misattributed completion of nested invocations", () => {
  const before = reach(account, "urn:inv:settings", "urn:inv:confirm");
  const candidate = permitted(before, "urn:t:accept");
  const after = kernel.apply(before, candidate);
  const situation = { model: model.graph, before, candidate };
  assert.equal(verified(situation, after), after);
  const [owner, settings, confirmation] = ["urn:j:account", "urn:j:settings", "urn:j:confirmation"].map((journey) => occurrenceOf(before, journey));
  const { invokedFrom: _, ...notInvoked } = settings!;

  rejected(situation, removeJourney(after, settings!.id), /would end invocation urn:inv:settings \(o\d+\) without a declared Transition/);
  rejected(situation, withJourney(after, notInvoked), /would alter invocation urn:inv:settings/);
  rejected(situation, withJourney(after, { ...settings!, invokedFrom: { edge: "urn:inv:settings", source: "o99" } }), /would alter invocation urn:inv:settings/);
  rejected(situation, withJourney(after, { ...settings!, vertexOccurrence: "o99" }), /would leave or replace the retained source o\d+ of invocation urn:inv:confirm/);
  rejected(situation, removeJourney(after, owner!.id), /would leave or replace the retained source o\d+ of invocation urn:inv:settings/);
  rejected(situation, withJourney(after, confirmation!), /would preserve invocation urn:inv:confirm \(o\d+\) although it takes a declared Transition/);
});

const nested = ["urn:inv:settings", "urn:inv:confirm"] as const;
const signedOut = "urn:j:account urn:s:signed-out active root";
const home = "urn:j:home urn:s:home active root";
const confirm = "urn:j:confirmation urn:s:confirm active root";

type Departure = Readonly<{ open?: OpenRef; path?: readonly string[]; edge: string; after: string }>;

const departures: Readonly<Record<string, Departure>> = {
  "to another Journey": { edge: "urn:out:home", after: home },
  "to a fresh outer Account": { edge: "urn:out:account", after: "urn:j:account urn:s:account active root" },
  "to a fresh intermediate Settings, not invoked": { edge: "urn:out:settings", after: "urn:j:settings urn:s:general active root" },
  "to the innermost State again, not invoked": { edge: "urn:out:confirm", after: confirm },
  "from repeated occurrences of one Journey": { path: [...nested, "urn:inv:again", "urn:inv:again"], edge: "urn:out:confirm", after: confirm },
  "out of a CompositeState that holds the outermost source": { open: framed, edge: "urn:out:signed-out", after: signedOut },
  "from a CompositeState child of the innermost Journey": { path: [...nested, "urn:t:steps"], edge: "urn:out:signed-out", after: signedOut }
};

for (const [name, { open = account, path = nested, edge, after: expected }] of Object.entries(departures)) {
  test(`a departure cancels every invocation it is inside of: ${name}`, () => {
    departsWhole(model, kernel, reach(open, ...path), edge, [expected]);
  });
}

test("a nested cancellation keeps what it does not leave, and refuses a destination that already has an occurrence", () => {
  const before = activateRoot(model.graph, reach(account, ...nested), "urn:e:home").configuration;
  const unrelated = occurrenceOf(before, "urn:j:home");
  const after = take(before, "urn:out:signed-out");
  assert.equal(after.journeys.get(unrelated.id), unrelated);
  assert.deepEqual(shape(after), [signedOut, home]);
  assert.match(offered(before, "urn:out:home")[0]!.reason!, /urn:j:home already has occurrence o\d+;/);
});

test("a required continuation of the innermost scope precedes a departure that would cancel", () => {
  const pending = reach(account, ...nested, "urn:t:steps", "urn:t:step-done");
  const [leave] = offered(pending, "urn:out:signed-out");
  assert.equal(leave!.supported, true);
  assert.equal(kernel.denialFor(pending, leave!)?.kind, "required");
  assert.deepEqual(kernel.permittedMoves(pending).map((item) => item.edge), ["urn:t:steps-done"]);
});

test("every movement to a bounded depth applies, through nested and recursive cancellations, with no dangling origin", () => {
  const invocations = (configuration: Configuration) => [...configuration.journeys.values()].filter((item) => item.invokedFrom).length;
  let cancelled = 0;
  for (const { before, after } of movements(kernel, [account, framed], 7)) {
    if (invocations(before) > 1 && invocations(after) === 0) cancelled++;
  }
  assert.ok(cancelled > 0);
});

test("the Scenario walk leaves through a nested cancellation with nothing unfinished", () => {
  const start = reach(account, ...nested, "urn:t:escalate");
  const walked = walk(model, start, occurrenceOf(start, "urn:j:account").id, defaults);
  assert.deepEqual([walked.moves.map((move) => move.candidate.edge), walked.endpoint, shape(walked.configuration)], [["urn:out:signed-out"], "exit", [signedOut]]);
});

test("replay and lowering perform a nested cancellation with its Effect and source-specific materialization, and no return", async () => {
  const document = await compilable();
  document["@context"].push(edContext("effect"));
  find(document, "urn:out:signed-out").effect = "urn:effect:signed-out";
  document.nodes = (document.nodes as unknown as Record<string, unknown>[]).filter((node) => node.id !== "urn:out:signed-out#mat" && node.id !== "urn:out:signed-out#mat:activate") as typeof document.nodes;
  document.nodes.push(
    { id: "urn:effect:signed-out", type: "Effect", label: "Signed out" },
    ...activationFrom("urn:m:confirm", "urn:out:signed-out", "urn:s:confirm", "urn:c:go")
  );
  const plan = await compileUjgJourneyPlan(document,
    followEdges({ entry: "urn:e:account", session: tester }, [...nested, "urn:out:signed-out"]));

  assert.deepEqual(plan.operations.map((operation) => [operation.source!.references!.graphNodeId, operation.opensEntry ?? false]), [
    ["urn:s:account", true], ["urn:inv:settings", false], ["urn:s:general", false], ["urn:inv:confirm", false], ["urn:s:confirm", false],
    ["urn:out:signed-out", false], ["urn:s:signed-out", false]
  ]);
  assert.deepEqual(performedWith(plan, "urn:out:signed-out"), [["urn:m:confirm"], ["urn:effect:signed-out"]]);
  assert.notEqual(plan.operations[6]!.source!.references!.occurrenceId, plan.operations[0]!.source!.references!.occurrenceId);
  assert.deepEqual(plan.source!.references!.unverifiedRetention, []);
});
