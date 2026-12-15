// Materialisations derived outside the authored documents: what the model resolves without them, the document it
// writes for them, and the plan it compiles from that document.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { keyboardInputModalityId, keyboardTextEntryInputModalityId, nextStopMoveKindId, pointAtMoveKindId, pointerInputModalityId, type ResolvedAccessibleLocator, type TransitionPlanOperation } from "@journey-mesh/execution-model";
import type { DerivedLocator, DerivedMaterialisation, DerivedWays, JourneyModelCompiler, MaterialisedMovement, RequiredMovement, ResolvedPath } from "@journey-mesh/plugin";
import { parseUjgDocument } from "../src/index.js";
import type { Resolver } from "../src/planner/resolver.js";
import { journeyMeshPlugin } from "../src/plugin.js";
import { edContext, edFixture, find, type EdFixture } from "./ed-fixtures.js";
import { edgePath } from "./support/resolvers.js";

/** A document without materializations, written to disk as an author has it. */
async function authored(t: TestContext, change: (document: EdFixture) => void = () => {}) {
  const document = edFixture();
  document.nodes = document.nodes.filter(({ id }) => !["urn:material", "urn:move", "urn:activate"].includes(id as string));
  change(document);
  const directory = await mkdtemp(join(tmpdir(), "ujg-materialisation-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "authored.ujg.jsonld");
  await writeFile(source, JSON.stringify(document).replaceAll("urn:presence", "urn:observation-event:presence"));
  const compiler: JourneyModelCompiler = await journeyMeshPlugin.create(undefined, {} as never, { extensions: {} });
  return { source, compiler, model: compiler.materialisation!, compile: (materialisation?: string) => compiler.compile(source, "urn:scenario", { ...(materialisation === undefined ? {} : { materialisation }) }) };
}

const movementsOf = ({ steps }: ResolvedPath): RequiredMovement[] => steps.filter((step) => step.kind === "required-movement");
const transitionsOf = (operations: readonly { kind: string }[]) => operations.filter((item): item is TransitionPlanOperation => item.kind === "transition");

const tab: DerivedLocator = { declared: "urn:locator" };
const open: DerivedLocator = { role: "button", accessibleName: "Open", features: { "accessible-name-exact": "true" } };
const byKeyboard = (moves: number, start: DerivedLocator = open): DerivedMaterialisation => ({
  label: "Tab, by keyboard", modalityId: keyboardInputModalityId, start,
  steps: [...Array.from({ length: moves }, (_, index) => ({ kind: "move" as const, moveKindId: nextStopMoveKindId, ...(index === moves - 1 ? { locator: tab } : {}) })), { kind: "activation" }]
});
const byPointer: DerivedMaterialisation = { label: "Tab, by pointer", modalityId: pointerInputModalityId, steps: [{ kind: "move", moveKindId: pointAtMoveKindId, locator: tab }, { kind: "activation" }] };
const ways: DerivedWays = { canonical: byKeyboard(2), fallbacks: [byPointer] };

test("a path is what the plan performs, with its movements still open", async (t) => {
  const { model, source, compile } = await authored(t);
  const { steps, ...path } = await model.resolvePath(source, "urn:scenario");
  await assert.rejects(compile(), /cannot complete without materialisations/, "compileEdJourneyPlan cannot bypass the no-materialisation rule");
  const [movement] = movementsOf({ steps, ...path });
  const text = await model.write("open", [{ source, movement: movement!, ways }]);
  const { operations, ...plan } = await compile(text);
  assert.deepEqual(path, plan);
  assert.deepEqual(steps.map((step) => step.kind), ["state", "required-movement", "state"]);
  assert.deepEqual(steps.map((step) => step.id), operations.map((op) => op.id));
  assert.deepEqual([movement!.sourceStates, movement!.direction, movement!.destination], [["urn:start"], undefined, undefined]);
  assert.deepEqual(movement!.requiredInputModalityProfiles.map(({ id }) => id), ["urn:profile"]);
  assert.equal("interaction" in movement!, false, "RequiredMovement never embeds an executable interaction");
});

test("the plan compiled from a generated document performs exactly the operations completed while deriving it", async (t) => {
  const { model, source, compile } = await authored(t);
  const [movement] = movementsOf(await model.resolvePath(source, "urn:scenario"));
  const item: MaterialisedMovement = { source, movement: movement!, ways };
  const completed = await model.complete(item);
  assert.ok(completed.interaction.kind === "input");
  const [canonical] = completed.interaction.materializations, [fallback] = completed.interaction.fallbacks!;
  assert.deepEqual([canonical!.label, canonical!.modality.id, canonical!.steps.map((step) => step.moveKind?.id ?? step.kind)], ["Tab, by keyboard", keyboardInputModalityId, [nextStopMoveKindId, nextStopMoveKindId, "activation"]]);
  assert.deepEqual([canonical!.startLocator?.role, canonical!.startLocator?.accessibleName, canonical!.startLocator?.features.map(({ name, value }) => [name, value])], ["button", "Open", [["accessible-name-exact", "true"]]]);
  assert.equal(canonical!.steps[1]!.locator?.id, "urn:locator", "a locator the author declared is referred to, not copied");
  assert.deepEqual([fallback!.modality.id, fallback!.startLocator], [pointerInputModalityId, undefined]);

  const text = await model.write("menu", [item]);
  assert.deepEqual(transitionsOf((await compile(text)).operations), [completed]);
  assert.equal(await model.write("menu", [item]), text, "the same derivation gives the same bytes");
  assert.equal(await model.write("menu", [item, item]), text, "and a way derived twice is declared once");
  assert.equal(parseUjgDocument(text).imports, undefined);
});

test("a generated document is the only source of materializations; authored materialisations are always refused", async (t) => {
  const { model, source, compile } = await authored(t, (document) => document.nodes.push(
    { id: "urn:own", type: "TransitionMaterialization", materializationTransition: "urn:transition", materializationModality: "ujgobservability:keyboard", materializationSteps: ["urn:own:1"] },
    { id: "urn:own:1", type: "ActivationStep", stepLocator: "urn:locator" }
  ));
  const refused = /urn:document declares urn:own; Journey Mesh performs only generated materialisations, so remove authored materialisations from model documents/;
  await assert.rejects(model.resolvePath(source, "urn:scenario"), refused);
  await assert.rejects(compile(`{"@context": ["${edContext("core")}"], "id": "urn:generated", "type": "UJGDocument", "nodes": []}`), refused);
  await assert.rejects(compile(), refused, "authored materialisations are refused even without a generated document");
});

test("an item takes from a document only what is about its own transitions", async (t) => {
  const { model, source } = await authored(t);
  const other = await authored(t, (document) => {
    for (const [id, key] of [["urn:child", "transitions"], ["urn:surface:command", "graphNode"]] as const) assert.ok(find(document, id)[key]);
    const renamed = JSON.parse(JSON.stringify(document).replaceAll("urn:transition", "urn:other-transition")) as EdFixture;
    document.nodes = renamed.nodes;
  });
  const [mine] = movementsOf(await model.resolvePath(source, "urn:scenario"));
  const [theirs] = movementsOf(await other.model.resolvePath(other.source, "urn:scenario"));
  const text = await model.write("both", [{ source, movement: mine!, ways }, { source: other.source, movement: theirs!, ways }]);
  const [performed] = transitionsOf((await other.compile(text)).operations);
  assert.deepEqual(performed, await other.model.complete({ source: other.source, movement: theirs!, ways }));
});

/** A second journey of the same graph, which takes no transition at all. */
const withIdleJourney = (document: EdFixture): void => {
  document.nodes.push(
    { id: "urn:idle-journey", type: "Journey", defaultEntry: "urn:idle-entry", entries: [{ id: "urn:idle-entry", type: "JourneyEntry", state: "urn:idle-composite" }],
      states: [{ id: "urn:idle-composite", type: "CompositeState", label: "Idle", subjourneys: ["urn:idle-child"] }] },
    { id: "urn:idle-child", type: "Journey", defaultEntry: "urn:idle-child-entry", entries: [{ id: "urn:idle-child-entry", type: "JourneyEntry", state: "urn:idle" }], states: [{ id: "urn:idle", type: "State" }] },
    { id: "urn:surface:idle", type: "Surface", graphNode: "urn:idle" },
    { id: "urn:binding:idle", type: "ObservationBinding", observeSurface: "urn:surface:idle", observationEvent: "urn:presence", expectedMatchCount: 1, locators: ["urn:locator"] },
    { id: "urn:entry-binding-idle", type: "EntryBinding", entry: "urn:idle-entry", bindingValue: "application.idle" },
    { id: "urn:scenario-idle", type: "Scenario" },
    { id: "urn:step-idle", type: "Step", scenario: "urn:scenario-idle", subject: "urn:idle-composite" }
  );
  find(document, "urn:touchpoint").journeys = ["urn:journey", "urn:idle-journey"];
};

test("an item takes only the transitions its journey performs, though its graph knows more", async (t) => {
  const { model, source, compiler } = await authored(t, withIdleJourney);
  const [movement] = movementsOf(await model.resolvePath(source, "urn:scenario"));
  // A way derived for the transition through a modality that this graph does not declare, as when another graph's journey performed it.
  const elsewhere: DerivedWays = { canonical: { ...byPointer, modalityId: "urn:modality:undeclared" }, fallbacks: [] };
  const text = await model.write("elsewhere", [{ source, movement: movement!, ways: elsewhere }]);
  await assert.rejects(compiler.compile(source, "urn:scenario", { materialisation: text }), /Missing UJG node urn:modality:undeclared/);
  assert.deepEqual(transitionsOf((await compiler.compile(source, "urn:scenario-idle", { materialisation: text })).operations), []);
});

/** The IDs of the materializations of an operation, as a record names them. */
const waysIn = (operation: TransitionPlanOperation): string[] =>
  operation.interaction.kind === "input" ? [...operation.interaction.materializations, ...(operation.interaction.fallbacks ?? [])].map(({ id }) => id) : [];

/** Two Personas whose graphs share the authored transition; only Bob's declares the touch modality. */
async function twoPersonas(t: TestContext) {
  const touch = "urn:modality:touch";
  const alice = await authored(t);
  const bob = await authored(t, (document) => { document.nodes.push({ id: touch, type: "InputModality" }); });
  const performing = async (persona: typeof alice, performed: DerivedWays) => {
    const [movement] = movementsOf(await persona.model.resolvePath(persona.source, "urn:scenario"));
    const item: MaterialisedMovement = { source: persona.source, movement: movement!, ways: performed };
    return { item, ids: waysIn(await persona.model.complete(item)) };
  };
  return { alice, bob, touch, performing };
}

test("two Personas perform the same transition through different modalities, and each is planned with its own ways", async (t) => {
  const { alice, bob, touch, performing } = await twoPersonas(t);
  const a = await performing(alice, { canonical: byKeyboard(2), fallbacks: [] });
  const b = await performing(bob, { canonical: { ...byKeyboard(1), label: "Tab, by touch", modalityId: touch }, fallbacks: [] });
  const text = await alice.model.write("both", [a.item, b.item]);
  const planned = async (persona: typeof alice, ways?: readonly string[]) =>
    transitionsOf((await persona.compiler.compile(persona.source, "urn:scenario", { materialisation: text, ...(ways ? { ways } : {}) })).operations);
  assert.deepEqual((await planned(alice, a.ids)).map(waysIn), [a.ids]);
  assert.deepEqual((await planned(bob, b.ids)).map(waysIn), [b.ids]);
  assert.deepEqual(await planned(alice, a.ids), [await alice.model.complete(a.item)]);
  // A way that is applicable to a journey is validated, never dropped: another Persona's way does not resolve in this graph.
  await assert.rejects(planned(alice), /Missing UJG node urn:modality:touch/, "every way of the transition, when none is named");
  await assert.rejects(planned(alice, [...a.ids, ...b.ids]), /Missing UJG node urn:modality:touch/, "a way that is named");
  // One intended way for each movement context and modality still holds when the Personas are from other graphs.
  const clash = await performing(bob, { canonical: byKeyboard(1), fallbacks: [] });
  await assert.rejects(alice.model.write("clash", [a.item, clash.item]), /with different steps/);
});

test("two Personas share a materialisation where their ways are the same, and a fallback only where it is named", async (t) => {
  const { alice, bob, performing } = await twoPersonas(t);
  const a = await performing(alice, { canonical: byKeyboard(2), fallbacks: [byPointer] });
  const b = await performing(bob, { canonical: byKeyboard(2), fallbacks: [] });
  const [canonical, fallback] = a.ids;
  assert.deepEqual(b.ids, [canonical], "the same way is the same materialization");
  const text = await alice.model.write("shared", [a.item, b.item]);
  assert.equal((parseUjgDocument(text).nodes ?? []).filter((node) => node.materializationTransition !== undefined).length, 2, "the canonical way is declared once, with Alice's fallback");
  const planned = async (persona: typeof alice, ways: readonly string[]) =>
    transitionsOf((await persona.compiler.compile(persona.source, "urn:scenario", { materialisation: text, ways })).operations).map(waysIn);
  assert.deepEqual(await planned(alice, a.ids), [[canonical, fallback]]);
  assert.deepEqual(await planned(bob, b.ids), [[canonical]], "Bob's journey does not take Alice's fallback");
  await assert.rejects(planned(bob, [fallback!]), /a fallback requires a TransitionMaterialization of the same movement context/);
});

test("a way that is named must be declared by the document and be about a transition that the journey takes", async (t) => {
  const { model, source, compiler } = await authored(t, withIdleJourney);
  const [movement] = movementsOf(await model.resolvePath(source, "urn:scenario"));
  const item: MaterialisedMovement = { source, movement: movement!, ways };
  const text = await model.write("named", [item]);
  const [id] = waysIn(await model.complete(item));
  const compile = (journey: string, named: readonly string[]) => compiler.compile(source, journey, { materialisation: text, ways: named });
  await assert.rejects(compile("urn:scenario", ["urn:missing"]), /urn:missing is named as performed by this journey, but the document does not declare it/);
  await assert.rejects(compile("urn:scenario-idle", [id!]), /is about urn:transition, which the journey does not take/);
  await assert.rejects(compile("urn:scenario", []), /cannot complete without materialisations/, "a journey that is named no way is planned with none");
});

test("two intended ways that the model cannot tell apart fail and name both places", async (t) => {
  const { model, source, compile } = await authored(t);
  const [movement] = movementsOf(await model.resolvePath(source, "urn:scenario"));
  const at = (id: string, canonical: DerivedMaterialisation): MaterialisedMovement => ({ source, movement: { ...movement!, id }, ways: { canonical, fallbacks: [] } });
  await assert.rejects(model.write("twice", [at("first", byKeyboard(1)), at("second", byKeyboard(2))]),
    /urn:transition is performed through observability:keyboard with different steps at first and at second, and the model can declare only one intended way/);
  assert.ok(await model.write("modes", [at("first", byKeyboard(1)), at("first", byPointer)]), "one way for each modality");
  const otherStart: DerivedLocator = { role: "button", accessibleName: "Close", features: { "accessible-name-exact": "true" } };
  const byStart = await model.write("starts", [at("first", byKeyboard(1, open)), at("second", byKeyboard(2, otherStart))]);
  const [op] = transitionsOf((await compile(byStart)).operations);
  assert.equal(op!.interaction.kind === "input" ? op!.interaction.materializations.length : 0, 2, "distinct physical starting contexts are distinct canonical ways");
});

test("the members that a movement lies at and in are declared as its ends, and tell its ways from those of the same movement elsewhere", async (t) => {
  const { model, source, compile } = await authored(t);
  const [movement] = movementsOf(await model.resolvePath(source, "urn:scenario"));
  const nameless: ResolvedAccessibleLocator = { id: "urn:journey-mesh:member:list", role: "list", features: [{ id: "name=NCCollectionViewCommon", label: "name", name: "name", value: "NCCollectionViewCommon" }], contexts: [] };
  const declared: ResolvedAccessibleLocator = { id: "urn:locator", features: [], contexts: [] };
  const between = (sourceLocator: ResolvedAccessibleLocator, destinationLocator: ResolvedAccessibleLocator): MaterialisedMovement =>
    ({ source, movement: { ...movement!, sourceLocator: { locator: sourceLocator, within: [] }, destinationLocator: { locator: destinationLocator, within: [] } }, ways: { canonical: { ...byPointer, steps: [{ kind: "activation", locator: tab }] }, fallbacks: [byKeyboard(1)] } });
  const item = between(nameless, declared);
  const [completed] = transitionsOf([await model.complete(item)]);
  assert.ok(completed!.interaction.kind === "input");
  const [way] = completed!.interaction.materializations, [fallback] = completed!.interaction.fallbacks!;
  assert.deepEqual([way!.sourceLocator?.id, way!.sourceLocator?.role, way!.sourceLocator?.accessibleName], [nameless.id, "list", undefined], "a member the page showed is declared as it was read");
  assert.equal(way!.destinationLocator?.id, "urn:locator", "a locator the author declared is referred to, not copied");
  assert.deepEqual([fallback!.sourceLocator?.id, fallback!.destinationLocator?.id], [nameless.id, "urn:locator"], "its fallbacks are the ways of the same movement between the same members");
  const text = await model.write("endpoints", [item]);
  assert.equal(parseUjgDocument(text).nodes?.filter((node) => node.materializationSourceLocator !== undefined).length, 2);
  await assert.rejects(compile(text), /cannot complete without materialisations/, "a way is not one of the movement between no members");
  const elsewhere = between(nameless, { ...nameless, id: "urn:journey-mesh:member:elsewhere" });
  const ends = (document: string) => (parseUjgDocument(document).nodes ?? []).filter((node) => node.materializationDestinationLocator !== undefined);
  assert.equal(ends(await model.write("both", [item, elsewhere])).length, 4, "the same movement between other members is declared with ways of its own, with no clash of intended ways");
});

test("a way derived where one of several States offers an entry transition names that State", async (t) => {
  const { model, source } = await authored(t);
  const [movement] = movementsOf(await model.resolvePath(source, "urn:scenario"));
  const offeredBy = async (...states: string[]) => {
    const { model, source } = await authored(t, (document) => {
      document.nodes.push({ id: "urn:compose", type: "OutgoingTransition", toEntry: "urn:entry", command: "urn:command" });
      for (const state of states) find(document, state).toEntryTransitions = ["urn:compose"];
    });
    const taken = { ...movement!, transition: { ...movement!.transition, id: "urn:compose" } };
    const { nodes = [] } = parseUjgDocument(await model.write("shared", [{ source, movement: taken, ways }]));
    return nodes.filter((node) => node.materializationTransition === "urn:compose").map((node) => node.materializationSourceState);
  };
  assert.deepEqual(await offeredBy("urn:start", "urn:done"), ["urn:start", "urn:start"], "for the intended way and for its fallback");
  assert.deepEqual(await offeredBy("urn:start"), [undefined, undefined]);
});

test("complete and compileEdJourneyPlan enforce the same no-materialisation rule for producer text entry", async (t) => {
  const { model, source, compile } = await authored(t);
  const [movement] = movementsOf(await model.resolvePath(source, "urn:scenario"));
  // Non-empty keyboard InputModalityProfile is NOT an interaction implementation in either complete or compile.
  await assert.rejects(model.complete({ source, movement: movement!, producerModalityId: keyboardInputModalityId }), /cannot complete without derived materialisations/);
  await assert.rejects(model.complete({ source, movement: movement!, producerModalityId: keyboardTextEntryInputModalityId }), /single-modality .* InputModalityProfile/);
  await assert.rejects(compile(), /cannot complete without materialisations/);

  const textProfile = [{ id: "p-text", modalities: [{ id: keyboardTextEntryInputModalityId }] }];
  const withTextProfile = { ...movement!, requiredInputModalityProfiles: textProfile };
  const completed = await model.complete({ source, movement: withTextProfile, producerModalityId: keyboardTextEntryInputModalityId });
  assert.equal(completed.kind, "transition");
  assert.deepEqual(completed.interaction.kind === "input" ? completed.interaction.materializations : null, []);

  // Direct compileEdJourneyPlan allows no-materialisation completion ONLY for single-modality producer text entry with an observation.
  const textEntryDoc = await authored(t, (document) => {
    document.nodes.push({ id: keyboardTextEntryInputModalityId, type: "InputModality" });
    find(document, "urn:profile").inputModalities = [keyboardTextEntryInputModalityId];
  });
  const compiledText = await textEntryDoc.compile();
  assert.deepEqual(transitionsOf(compiledText.operations)[0]!.interaction, {
    kind: "input",
    requiredInputModalityProfiles: [{ id: "urn:profile", modalities: [{ id: keyboardTextEntryInputModalityId }] }],
    materializations: []
  });

  // Multi-modality profile containing text entry, or missing observation, is rejected by both complete and compile.
  const multiProfile = [{ id: "p-multi", modalities: [{ id: keyboardTextEntryInputModalityId }, { id: keyboardInputModalityId }] }];
  await assert.rejects(model.complete({ source, movement: { ...movement!, requiredInputModalityProfiles: multiProfile }, producerModalityId: keyboardTextEntryInputModalityId }), /single-modality/);
  const { observation: _obs, ...unobserved } = withTextProfile;
  await assert.rejects(model.complete({ source, movement: unobserved, producerModalityId: keyboardTextEntryInputModalityId }), /observable target/);

  const multiDoc = await authored(t, (document) => {
    document.nodes.push({ id: keyboardTextEntryInputModalityId, type: "InputModality" });
    find(document, "urn:profile").inputModalities = [keyboardTextEntryInputModalityId, "ujgobservability:keyboard"];
  });
  await assert.rejects(multiDoc.compile(), /cannot complete without materialisations/);
});

test("the digest of a source covers what it says, and not how it is written down", async (t) => {
  const one = await authored(t), same = await authored(t, (document) => document.nodes.reverse());
  const changed = await authored(t, (document) => { find(document, "urn:locator").role = "link"; });
  const [first, reordered, different] = await Promise.all([one, same, changed].map(({ model, source }) => model.digest(source)));
  assert.equal(first, reordered);
  assert.notEqual(first, different);
});

test("a path is resolved once to select what a generated document declares for it and to compile the plan from it", async (t) => {
  const { model, source } = await authored(t);
  const resolved = await model.resolvePath(source, "urn:scenario");
  const [movement] = movementsOf(resolved);
  const text = await model.write("open", [{ source, movement: movement!, ways }]);
  /** A resolver that opens the path as it began and takes its one movement, counted: every resolution of a path asks it once. */
  const { actorId: personaId, touchpointId, entry, entryOpening } = resolved.steps[0]!;
  const path = edgePath("counted", { entry: (entryOpening?.entry ?? entry).id, session: { personaId, touchpointId } }, [movement!.transition.id]);
  let resolutions = 0;
  const counted: Resolver = { name: "counted", resolve: (input) => { resolutions += 1; return path.resolve(input); } };
  const compiler = await journeyMeshPlugin.create(undefined, {} as never, { extensions: { ext: { resolvers: { counted } } } });
  const plan = await compiler.compile(source, "urn:scenario", { materialisation: text, resolver: { use: "ext/counted" } });
  assert.deepEqual(transitionsOf(plan.operations).map((operation) => operation.interaction.kind), ["input"]);
  assert.equal(resolutions, 1);
  await compiler.materialisation!.resolvePath(source, "urn:scenario", { resolver: { use: "ext/counted" } });
  assert.equal(resolutions, 2, "resolving a path for what a page may still show is one resolution, and so is each one after it");
});
