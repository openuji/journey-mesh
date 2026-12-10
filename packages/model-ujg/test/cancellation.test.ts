// Invocation cancellation: an authorized OutgoingTransition taken from inside an invoked Journey leaves it and its
// retained source's scope without a return. Expected configurations are stated here, not derived from the calculation.
import assert from "node:assert/strict";
import test from "node:test";

import type { TransitionPlanOperation } from "@journey-mesh/execution-model";

import type { OpenRef } from "../src/extension.js";
import { compileUjgJourneyPlan, loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "../src/index.js";
import { buildUjgModel } from "../src/model/build.js";
import type { Candidate } from "../src/semantics/candidates.js";
import { invokingSource, withComposite, withJourney, type Configuration } from "../src/semantics/configuration.js";
import { createKernel, verifyInvocations } from "../src/semantics/kernel.js";
import { activateRoot, removeJourney } from "../src/semantics/scope.js";
import { resolveMove } from "../src/semantics/walk.js";
import { edContext, find } from "./ed-fixtures.js";
import { observable, readFixture, tester, withActor } from "./support/observable.js";
import { followEdges } from "./support/resolvers.js";

const fixture = new URL("./fixtures/ed/semantics/cancellation.yamlld", import.meta.url);
const model = buildUjgModel(await loadUjgDocumentGraph(await readFixture(fixture) as unknown as UjgDocument));
const kernel = createKernel(model);

const signedIn: OpenRef = { entry: "urn:e:signed-in" };
const dock: OpenRef = { entry: "urn:s:dock" };

const offered = (configuration: Configuration, edge: string) => kernel.candidates(configuration).filter((item) => item.edge === edge);
/** The one candidate of `edge` the configuration permits; a deferred sibling's is not it. */
function permitted(configuration: Configuration, edge: string): Candidate {
  const found = kernel.permittedMoves(configuration).filter((item) => item.edge === edge);
  assert.equal(found.length, 1, `expected one permitted ${edge}`);
  return found[0]!;
}
const take = (configuration: Configuration, edge: string) => kernel.apply(configuration, permitted(configuration, edge));
const reach = (open: OpenRef, ...edges: string[]) => edges.reduce(take, kernel.open(open));
const occurrenceOf = (configuration: Configuration, journey: string) => [...configuration.journeys.values()].find((item) => item.journey === journey)!;
const alongside = (configuration: Configuration, entry: string) => activateRoot(model, configuration, entry).configuration;
const shape = (configuration: Configuration) => [...configuration.journeys.values()]
  .map((item) => `${item.journey} ${item.vertex} ${item.status}${item.parentScope === undefined ? " root" : ""}${item.invokedFrom ? ` by ${item.invokedFrom.edge}` : ""}`)
  .sort();
const composites = (configuration: Configuration) => [...configuration.composites.values()].map((item) => item.composite).sort();
const reused = (before: Configuration, after: Configuration) => [...after.journeys.keys()].filter((id) => before.journeys.has(id));

const signedOut = "urn:j:account urn:s:signed-out active root";

type Departure = Readonly<{ open?: OpenRef; path?: readonly string[]; edge: string; after: readonly string[] }>;

const departures: Readonly<Record<string, Departure>> = {
  "a fresh occurrence of the retained source Journey": { edge: "urn:out:sign-out", after: [signedOut] },
  "a different Journey": { edge: "urn:out:home", after: ["urn:j:home urn:s:home active root"] },
  "the same State again": { path: ["urn:t:privacy"], edge: "urn:out:account", after: ["urn:j:account urn:s:signed-in active root"] },
  "the invoked Journey, not invoked": { path: ["urn:t:privacy"], edge: "urn:out:restart-settings", after: ["urn:j:settings urn:s:general active root"] },
  "from a CompositeState nested in the invoked Journey": { path: ["urn:t:security"], edge: "urn:out:sign-out", after: [signedOut] },
  "a retained source in an unowned root CompositeState": { open: dock, edge: "urn:out:sign-out", after: [signedOut] }
};

for (const [name, { open = signedIn, path = [], edge, after: expected }] of Object.entries(departures)) {
  test(`a departure from inside an invocation cancels it: ${name}`, () => {
    const before = reach(open, "urn:inv:settings", ...path);
    const candidate = permitted(before, edge);
    assert.deepEqual([...kernel.footprint(before, candidate).writes].sort(), [...before.journeys.keys()].sort());
    const after = kernel.apply(before, candidate);
    assert.deepEqual([shape(after), composites(after), reused(before, after)], [expected, [], []]);
    assert.equal(resolveMove(model, candidate, before, after).invocationReturn, undefined);
    assert.equal(kernel.completionBlocker(after), undefined);
  });
}

test("a cancellation leaves an unrelated occurrence exactly as it was", () => {
  const before = alongside(reach(signedIn, "urn:inv:settings"), "urn:e:home");
  const home = occurrenceOf(before, "urn:j:home");
  const after = take(before, "urn:out:sign-out");
  assert.equal(after.journeys.get(home.id), home);
  assert.deepEqual(shape(after), [signedOut, "urn:j:home urn:s:home active root"]);
});

test("movement continues in the destination a cancellation opened", () => {
  // The fresh signed-in stay invokes again, and its own completion returns to that stay.
  const again = reach(signedIn, "urn:inv:settings", "urn:t:privacy", "urn:out:account", "urn:inv:settings");
  const source = occurrenceOf(again, "urn:j:account");
  const save = permitted(again, "urn:t:save");
  const saved = kernel.apply(again, save);
  assert.deepEqual(resolveMove(model, save, again, saved).invocationReturn, { edge: "urn:inv:settings", source: source.vertexOccurrence, exit: "urn:x:saved" });
  assert.equal(saved.journeys.get(source.id), source);

  // The Settings it opened as a root Journey is not invoked: its exit is an exit, not a return.
  const restarted = reach(signedIn, "urn:inv:settings", "urn:t:privacy", "urn:out:restart-settings");
  assert.deepEqual(shape(take(restarted, "urn:t:save")), ["urn:j:settings urn:x:saved exited root"]);

  // Every supported movement from every configuration reached through a cancellation applies, and no origin dangles.
  const queue = [signedIn, dock].map((open) => ({ configuration: kernel.open(open), cancelled: false }));
  const seen = new Set<string>();
  let continued = 0;
  for (const { configuration, cancelled } of queue) {
    for (const candidate of kernel.permittedMoves(configuration).filter((item) => item.supported)) {
      const after = kernel.apply(configuration, candidate);
      assert.ok([...after.journeys.values()].every((item) => !item.invokedFrom || invokingSource(after, item)), candidate.edge);
      const returned = resolveMove(model, candidate, configuration, after).invocationReturn !== undefined;
      const cancels = !returned && [...configuration.journeys.values()].some((item) => item.invokedFrom && !after.journeys.has(item.id));
      if (cancelled) continued++;
      const key = `${cancelled || cancels} ${shape(after)} ${composites(after)}`;
      if (!seen.has(key)) queue.push({ configuration: after, cancelled: cancelled || cancels });
      seen.add(key);
    }
  }
  assert.ok(continued > 0);
});

test("ordinary completion still returns to the exact retained source", () => {
  const opened = kernel.open(signedIn);
  for (const edge of ["urn:t:save", "urn:t:cancel"]) {
    const invoked = take(opened, "urn:inv:settings");
    const returned = take(invoked, edge);
    assert.deepEqual(returned.journeys, opened.journeys, edge);
    // The suspended stay originates nothing while the invocation runs.
    const suspended = occurrenceOf(opened, "urn:j:account").vertexOccurrence;
    assert.deepEqual(kernel.candidates(invoked).filter((item) => item.sourceVertex === suspended), []);
  }
});

test("a pending required exit continuation still precedes a departure that would cancel", () => {
  const pending = reach(signedIn, "urn:inv:settings", "urn:t:security", "urn:t:panel-done");
  const [leave] = offered(pending, "urn:out:sign-out");
  assert.equal(leave!.supported, true);
  assert.equal(kernel.denialFor(pending, leave!)?.kind, "required");
  assert.deepEqual(kernel.permittedMoves(pending).map((item) => item.edge), ["urn:t:security-done"]);
});

/** `before` with Help invoked from the current stay of `journey`, which the binding performs no movement to reach. */
function withHelpInvokedBy(before: Configuration, journey: string): Configuration {
  const { configuration, occurrence } = activateRoot(model, before, "urn:e:help");
  const invokedFrom = { edge: "urn:inv:help", source: occurrenceOf(before, journey).vertexOccurrence };
  return withJourney(configuration, { ...configuration.journeys.get(occurrence)!, invokedFrom });
}

test("the departures the binding defers stay refused", () => {
  const settings = reach(signedIn, "urn:inv:settings");
  const security = take(settings, "urn:t:security");
  const docked = reach(dock, "urn:inv:settings");
  const deferred: ReadonlyArray<readonly [Configuration, string, RegExp]> = [
    [withHelpInvokedBy(settings, "urn:j:settings"), "urn:out:sign-out", /leaving invocation urn:inv:help \(o\d+\) would also cancel invocation urn:inv:settings \(o\d+\); nested invocation cancellation is not supported$/],
    [docked, "urn:out:sign-out", /^leaving suspended source o\d+ while invocation urn:inv:settings \(o\d+\) is active is not supported$/],
    // Cancelling one invocation does not lift another's suspension in the scope that leaves with it.
    [withHelpInvokedBy(docked, "urn:j:status"), "urn:out:sign-out", /^leaving suspended source o\d+ while invocation urn:inv:help \(o\d+\) is active is not supported$/],
    [alongside(settings, "urn:e:signed-out"), "urn:out:sign-out", /urn:j:account already has occurrence o\d+;/],
    [alongside(settings, "urn:e:home"), "urn:out:home", /urn:j:home already has occurrence o\d+;/],
    [security, "urn:out:restart-panel", /urn:j:panel already has occurrence o\d+;/],
    [settings, "urn:out:quiet-sign-out", /an OutgoingTransition without a Command is not supported$/]
  ];
  for (const [configuration, edge, reason] of deferred) {
    // The dock offers the same edge twice: the source-side one is the first, from the retained sibling.
    const [candidate] = offered(configuration, edge);
    assert.equal(candidate!.supported, false, edge);
    assert.match(candidate!.reason!, reason);
    assert.throws(() => kernel.apply(configuration, candidate!), /is not supported/);
  }
});

const rejected = (before: Configuration, candidate: Candidate, corrupted: Configuration, breach: RegExp) =>
  assert.throws(() => verifyInvocations(model, before, corrupted, candidate),
    (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && breach.test(error.message));

test("invocation integrity verification rejects an incomplete departure", () => {
  const before = alongside(reach(dock, "urn:inv:settings"), "urn:e:home");
  const signOut = permitted(before, "urn:out:sign-out");
  const after = kernel.apply(before, signOut);
  assert.equal(verifyInvocations(model, before, after, signOut), after);

  // The invoked Journey, the retained source, its sibling and their CompositeState each have to leave.
  for (const journey of ["urn:j:settings", "urn:j:toolbar", "urn:j:status"]) {
    const kept = occurrenceOf(before, journey);
    rejected(before, signOut, withJourney(after, kept), new RegExp(`would keep ${kept.id}, which cancelling invocation urn:inv:settings \\(o\\d+\\) leaves$`));
  }
  const [frame] = before.composites.values();
  rejected(before, signOut, withComposite(after, frame!), new RegExp(`would keep ${frame!.id}, which cancelling`));

  // What the departure does not leave stays as it was, and nothing arrives invoked.
  const home = occurrenceOf(before, "urn:j:home");
  const changed = new RegExp(`would change ${home.id}, which cancelling invocation urn:inv:settings \\(o\\d+\\) does not leave$`);
  rejected(before, signOut, removeJourney(after, home.id), changed);
  rejected(before, signOut, withJourney(after, { ...home, status: "exited" }), changed);
  const arrived = occurrenceOf(after, "urn:j:account");
  rejected(before, signOut, withJourney(after, { ...arrived, invokedFrom: { edge: "urn:inv:settings", source: home.vertexOccurrence } }), /would arrive invoked while cancelling/);
});

test("invocation integrity verification accepts a cancellation only from the movement that grounds it", () => {
  const before = reach(dock, "urn:inv:settings");
  const signOut = permitted(before, "urn:out:sign-out");
  const after = kernel.apply(before, signOut);
  const settings = occurrenceOf(before, "urn:j:settings");
  const refused = new RegExp(`would leave or replace the retained source ${settings.invokedFrom!.source} of invocation urn:inv:settings`);
  const [sibling] = offered(before, "urn:out:sign-out").filter((item) => item.source !== signOut.source);
  const fabricated: Readonly<Record<string, Candidate>> = {
    "the same edge taken beside the invocation": sibling!,
    "an edge the current State does not offer": { ...signOut, edge: "urn:out:account" },
    "another stay of the source": { ...signOut, sourceVertex: "o99" },
    "a local Transition": permitted(before, "urn:t:privacy"),
    "the invocation's own exit": permitted(before, "urn:t:save")
  };
  for (const [name, candidate] of Object.entries(fabricated)) {
    assert.doesNotThrow(() => rejected(before, candidate, after, refused), name);
  }
});

test("replay accepts a cancellation, and lowering performs it with its Effect and source-specific materialization", async () => {
  const document = withActor(observable(await readFixture(fixture)), "urn:j:account");
  document["@context"].push(edContext("effect"), edContext("operability"), edContext("entry-binding"));
  find(document, "urn:out:sign-out").effect = "urn:effect:signed-out";
  const material = (id: string, state: string) => [
    { id, type: "TransitionMaterialization", materializationTransition: "urn:out:sign-out", materializationModality: "ujgobservability:keyboard", materializationSourceState: state, materializationSteps: [`${id}:activate`] },
    { id: `${id}:activate`, type: "ActivationStep", stepLocator: "urn:c:sign-out#locator" }
  ];
  // Both entries are bound: a destination reached by Graph movement is still never opened.
  const binding = (entry: string) => ({ id: `${entry}#binding`, type: "EntryBinding", entry, bindingValue: entry });
  document.nodes.push(
    binding("urn:e:signed-in"), binding("urn:e:signed-out"),
    { id: "urn:effect:signed-out", type: "Effect", label: "Signed out" }, ...material("urn:m:general", "urn:s:general"), ...material("urn:m:status", "urn:s:status")
  );
  const compile = (...edges: string[]) => compileUjgJourneyPlan(structuredClone(document) as unknown as UjgDocument,
    followEdges({ entry: "urn:e:signed-in", session: tester }, ["urn:inv:settings", ...edges, "urn:out:sign-out"]));

  const plan = await compile();
  assert.deepEqual(plan.operations.map((operation) => [operation.source!.references!.graphNodeId, operation.opensEntry ?? false]), [
    ["urn:s:signed-in", true], ["urn:inv:settings", false], ["urn:s:general", false], ["urn:out:sign-out", false], ["urn:s:signed-out", false]
  ]);
  const signOut = (compiled: typeof plan) => compiled.operations.find((operation): operation is TransitionPlanOperation =>
    operation.kind === "transition" && operation.transition.id === "urn:out:sign-out")!;
  const materializations = (compiled: typeof plan) => {
    const { interaction } = signOut(compiled);
    return interaction.kind === "input" ? interaction.materializations.map((item) => item.id) : [];
  };
  assert.deepEqual([materializations(plan), signOut(plan).effects.map((effect) => effect.id)], [["urn:m:general"], ["urn:effect:signed-out"]]);
  assert.deepEqual(materializations(await compile("urn:t:security")), ["urn:m:status"]);
});
