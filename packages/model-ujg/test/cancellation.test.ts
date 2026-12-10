// Invocation cancellation: an authorized OutgoingTransition taken from inside an invoked Journey leaves it and its
// retained source's scope without a return. Expected configurations are stated here, not derived from the calculation.
import assert from "node:assert/strict";
import test from "node:test";

import type { TransitionPlanOperation } from "@journey-mesh/execution-model";

import type { OpenRef } from "../src/extension.js";
import { compileUjgJourneyPlan, loadUjgDocumentGraph, UjgCompileError, type UjgDocument } from "../src/index.js";
import { buildUjgModel } from "../src/model/build.js";
import type { UjgModel } from "../src/model/model.js";
import type { Candidate } from "../src/semantics/candidates.js";
import { invokingSource, withComposite, withJourney, type Configuration, type JourneyOccurrence } from "../src/semantics/configuration.js";
import { createKernel, verifyInvocations } from "../src/semantics/kernel.js";
import type { Movement, Situation } from "../src/semantics/movement.js";
import { activateRoot, removeJourney } from "../src/semantics/scope.js";
import { resolveMove } from "../src/semantics/walk.js";
import { edContext, find } from "./ed-fixtures.js";
import { statedMovement } from "./support/movement.js";
import { observable, readFixture, tester, withActor } from "./support/observable.js";
import { followEdges } from "./support/resolvers.js";

const fixture = new URL("./fixtures/ed/semantics/cancellation.yamlld", import.meta.url);
const model = buildUjgModel(await loadUjgDocumentGraph(await readFixture(fixture) as unknown as UjgDocument));
const kernel = createKernel(model);

const signedIn: OpenRef = { entry: "urn:e:signed-in" };
const dock: OpenRef = { entry: "urn:s:dock" };

const offered = (configuration: Configuration, edge: string) => kernel.candidates(configuration).filter((item) => item.edge === edge);
/** The one candidate of `edge` the configuration permits; a deferred sibling's is not it. */
function permitted(configuration: Configuration, edge: string, semantics = kernel): Candidate {
  const found = semantics.permittedMoves(configuration).filter((item) => item.edge === edge);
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

/** Verification as application runs it, unless another movement is claimed for the candidate. */
const verified = ({ model, before, candidate }: Situation, after: Configuration, movement = statedMovement(model, before, candidate)!) =>
  verifyInvocations({ model, before, candidate }, movement, after);
const rejected = (situation: Situation, corrupted: Configuration, breach: RegExp, movement?: Movement) =>
  assert.throws(() => verified(situation, corrupted, movement),
    (error: unknown) => error instanceof UjgCompileError && error.code === "unsupported-feature" && breach.test(error.message));

/** Takes the one permitted `edge`, giving what verification judges and what it accepts. */
function departing(semantics: UjgModel, before: Configuration, edge: string) {
  const performing = createKernel(semantics);
  const candidate = permitted(before, edge, performing);
  const situation = { model: semantics, before, candidate };
  const after = performing.apply(before, candidate);
  assert.equal(verified(situation, after), after);
  return { situation, after };
}

test("invocation integrity verification rejects an incomplete departure", () => {
  const before = alongside(reach(dock, "urn:inv:settings"), "urn:e:home");
  const { situation, after } = departing(model, before, "urn:out:sign-out");

  // The invoked Journey, the retained source, its sibling and their CompositeState each have to leave.
  for (const journey of ["urn:j:settings", "urn:j:toolbar", "urn:j:status"]) {
    const kept = occurrenceOf(before, journey);
    rejected(situation, withJourney(after, kept), new RegExp(`would keep ${kept.id}, which cancelling invocation urn:inv:settings \\(o\\d+\\) leaves$`));
  }
  const [frame] = before.composites.values();
  rejected(situation, withComposite(after, frame!), new RegExp(`would keep ${frame!.id}, which cancelling`));

  // What the departure does not leave stays as it was.
  const home = occurrenceOf(before, "urn:j:home");
  const changed = new RegExp(`would change ${home.id}, which cancelling invocation urn:inv:settings \\(o\\d+\\) does not leave$`);
  rejected(situation, removeJourney(after, home.id), changed);
  rejected(situation, withJourney(after, { ...home, status: "exited" }), changed);
});

test("invocation integrity verification rejects a missing, incorrect or reused destination arrival", () => {
  const before = alongside(reach(dock, "urn:inv:settings"), "urn:e:help");
  const { situation, after } = departing(model, before, "urn:out:sign-out");
  const arrived = occurrenceOf(after, "urn:j:account");
  const settings = occurrenceOf(before, "urn:j:settings");
  const missing = removeJourney(after, arrived.id);
  const altered = (change: Partial<JourneyOccurrence>) => withJourney(after, { ...arrived, ...change });
  const identified = (id: string) => withJourney(missing, { ...arrived, id });

  const missed: Readonly<Record<string, Configuration>> = {
    "no destination": missing,
    "another Journey": alongside(missing, "urn:e:home"),
    "another entry of the Journey": altered({ entry: "urn:e:signed-in", vertex: "urn:s:signed-in" }),
    "another State": altered({ vertex: "urn:s:signed-in" }),
    "another entry recorded at the declared State": altered({ entry: "urn:e:signed-in" }),
    "an exited destination": altered({ status: "exited" }),
    "an invoked destination": altered({ invokedFrom: { edge: "urn:inv:settings", source: settings.vertexOccurrence } }),
    "a second arrival": alongside(after, "urn:e:home")
  };
  for (const [name, corrupted] of Object.entries(missed)) {
    assert.doesNotThrow(() => rejected(situation, corrupted, /would not arrive at urn:e:signed-out while cancelling/), name);
  }

  const reusing: Readonly<Record<string, Configuration>> = {
    "a departed stay as the destination's stay": altered({ vertexOccurrence: settings.vertexOccurrence }),
    "a departed stay as the destination's identity": identified(settings.vertexOccurrence),
    "one identity for the destination and its stay": altered({ vertexOccurrence: arrived.id }),
    "an identity not yet allocated": altered({ vertexOccurrence: `o${after.next}` }),
    "a counter that would allocate the destination again": { ...after, next: before.next }
  };
  for (const [name, corrupted] of Object.entries(reusing)) {
    assert.doesNotThrow(() => rejected(situation, corrupted, /would reuse an occurrence identity on arriving at urn:e:signed-out while cancelling/), name);
  }
  rejected(situation, identified(settings.id), new RegExp(`would keep ${settings.id}, which cancelling`));
});

test("invocation integrity verification checks the whole scope a CompositeState destination opens", async () => {
  const document = await readFixture(new URL("./fixtures/ed/executable/account-settings.yamlld", import.meta.url));
  // A second entry, so that the child can arrive at one the Graph does not select.
  (find(document, "urn:journey:guest").entries as unknown[]).push({ type: "JourneyEntry", id: "urn:entry:guest-help", state: "urn:state:help" });
  const accounts = buildUjgModel(await loadUjgDocumentGraph(document as unknown as UjgDocument));
  const performing = createKernel(accounts);
  const opened = performing.open({ entry: "urn:entry:signed-in" });
  const before = performing.apply(opened, permitted(opened, "urn:inv:settings", performing));
  const { situation, after } = departing(accounts, before, "urn:out:sign-out");
  const child = occurrenceOf(after, "urn:journey:guest");
  const [frame] = after.composites.values();
  const beside = `o${after.next}`;

  const missed: Readonly<Record<string, Configuration>> = {
    "a missing child": removeJourney(after, child.id),
    "a child at an unselected entry": withJourney(after, { ...child, entry: "urn:entry:guest-help", vertex: "urn:state:help" }),
    "a child at another State": withJourney(after, { ...child, vertex: "urn:state:help" }),
    "no CompositeState": { ...after, composites: new Map() },
    "a CompositeState beside the destination": withComposite(after, { ...frame!, id: beside, children: [] }),
    "a Journey beside the destination": withJourney(after, { ...child, id: beside, parentScope: beside }),
    // The upward links, which later lifecycle calculations follow.
    "a child that points at another scope": withJourney(after, { ...child, parentScope: beside }),
    "a CompositeState that points at another Journey": withComposite(after, { ...frame!, parentJourney: beside })
  };
  for (const [name, corrupted] of Object.entries(missed)) {
    assert.doesNotThrow(() => rejected(situation, corrupted, /would not arrive at urn:entry:signed-out while cancelling/), name);
  }
  const reused = withJourney(after, { ...child, vertexOccurrence: occurrenceOf(before, "urn:journey:settings").vertexOccurrence });
  rejected(situation, reused, /would reuse an occurrence identity on arriving at urn:entry:signed-out/);
});

test("invocation integrity verification accepts a cancellation only from the movement that grounds it", () => {
  const before = reach(dock, "urn:inv:settings");
  const { situation, after } = departing(model, before, "urn:out:sign-out");
  const signOut = situation.candidate;
  const departure = statedMovement(model, before, signOut) as Extract<Movement, { kind: "depart" }>;
  const settings = occurrenceOf(before, "urn:j:settings");
  const refused = new RegExp(`would leave or replace the retained source ${settings.invokedFrom!.source} of invocation urn:inv:settings`);
  const [sibling] = offered(before, "urn:out:sign-out").filter((item) => item.source !== signOut.source);
  const privacy = permitted(before, "urn:t:privacy");
  const claimed: Readonly<Record<string, readonly [Candidate, Movement?]>> = {
    "the same edge taken beside the invocation": [sibling!],
    "an edge the current State does not offer": [{ ...signOut, edge: "urn:out:account" }, departure],
    "another stay of the source": [{ ...signOut, sourceVertex: "o99" }, departure],
    "a departure to another entry": [signOut, { ...departure, entry: "urn:e:home" }],
    "a departure of another occurrence": [signOut, { ...departure, occurrence: sibling!.source }],
    "no departure": [signOut, statedMovement(model, before, privacy)],
    "a local Transition": [privacy],
    "the invocation's own exit": [permitted(before, "urn:t:save")]
  };
  for (const [name, [candidate, movement]] of Object.entries(claimed)) {
    assert.doesNotThrow(() => rejected({ ...situation, candidate }, after, refused, movement), name);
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
