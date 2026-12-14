// Graph: Journeys, vertices and transitions become records, and Graph structure is validated on its own.
import assert from "node:assert/strict";
import test from "node:test";

import { find } from "../ed-fixtures.js";
import { documentOf, edit, fixture, invalid, load, modelOf, recordsOf, specDocument } from "../support/documents.js";

type Json = Record<string, unknown>;

test("Journeys, entries, vertices and transitions become records that name their Journey", async () => {
  const { graph } = await modelOf(documentOf(["graph"],
    {
      id: "urn:journey", type: "Journey", label: "Account", defaultEntry: "urn:entry",
      entries: [{ id: "urn:entry", type: "JourneyEntry", state: "urn:page" }],
      states: [{ id: "urn:page", type: "CompositeState", label: "Page", subjourneys: ["urn:form"] }, { id: "urn:saved", type: "State" }],
      transitions: [{ id: "urn:after", type: "Transition", from: "urn:page", fromExit: "urn:submitted", to: "urn:saved" }]
    },
    {
      id: "urn:form", type: "Journey", entries: [{ id: "urn:form-entry", type: "JourneyEntry", state: "urn:name" }],
      states: [{ id: "urn:name", type: "State" }, { id: "urn:mail", type: "State" }], exits: [{ id: "urn:submitted", type: "JourneyExit" }],
      transitions: [
        { id: "urn:beside", type: "AdjacentTransition", from: "urn:name", to: "urn:mail" },
        { id: "urn:submit", type: "Transition", from: "urn:mail", to: "urn:submitted", command: { id: "urn:save", type: "Command" } }
      ]
    },
    { id: "urn:index", type: "JourneyEntryIndex", entries: ["urn:entry"] }
  ));
  assert.deepEqual(recordsOf(graph.journeys), [
    { id: "urn:form", entries: ["urn:form-entry"], states: ["urn:mail", "urn:name"], transitions: ["urn:beside", "urn:submit"], exits: ["urn:submitted"] },
    { id: "urn:journey", label: "Account", entries: ["urn:entry"], defaultEntry: "urn:entry", states: ["urn:page", "urn:saved"], transitions: ["urn:after"], exits: [] }
  ]);
  assert.deepEqual(recordsOf(graph.entries), [
    { id: "urn:entry", journey: "urn:journey", state: "urn:page" }, { id: "urn:form-entry", journey: "urn:form", state: "urn:name" }
  ]);
  assert.deepEqual(recordsOf(graph.vertices), [
    { id: "urn:mail", journey: "urn:form", kind: "state", toEntryTransitions: [] },
    { id: "urn:name", journey: "urn:form", kind: "state", toEntryTransitions: [] },
    { id: "urn:saved", journey: "urn:journey", kind: "state", toEntryTransitions: [] },
    { id: "urn:page", label: "Page", journey: "urn:journey", kind: "composite", subjourneys: ["urn:form"] },
    { id: "urn:submitted", journey: "urn:form", kind: "exit" }
  ]);
  assert.deepEqual(recordsOf(graph.transitions), [
    { id: "urn:after", kind: "transition", from: "urn:page", to: "urn:saved", fromExit: "urn:submitted" },
    { id: "urn:submit", kind: "transition", from: "urn:mail", to: "urn:submitted", command: "urn:save" },
    { id: "urn:beside", kind: "adjacent", from: "urn:name", to: "urn:mail" }
  ]);
  assert.deepEqual(recordsOf(graph.commands), [{ id: "urn:save" }]);
  assert.deepEqual(recordsOf(graph.entryIndexes), [{ id: "urn:index", entries: ["urn:entry"] }]);
});

test("entry transitions know the States that offer them, and how their destination is chosen", async () => {
  const { graph } = await modelOf(documentOf(["graph"],
    {
      id: "urn:journey", type: "Journey", entries: [{ id: "urn:entry", type: "JourneyEntry", state: "urn:list" }],
      states: [
        { id: "urn:list", type: "State", toEntryTransitions: ["urn:open", "urn:help"] }, { id: "urn:detail", type: "State", toEntryTransitions: ["urn:help"] }
      ]
    },
    { id: "urn:help", type: "OutgoingTransition", toEntry: "urn:entry" },
    { id: "urn:open", type: "OutgoingTransition", entrySelector: { id: "urn:selector", type: "EntrySelector", candidateJourneys: ["urn:journey"] } }
  ));
  assert.deepEqual(recordsOf(graph.entrySelectors), [{ id: "urn:selector", candidateJourneys: ["urn:journey"] }]);
  assert.deepEqual(recordsOf(graph.entryTransitions), [
    { id: "urn:help", kind: "outgoing", sources: ["urn:detail", "urn:list"], toEntry: "urn:entry" },
    { id: "urn:open", kind: "outgoing", sources: ["urn:list"], entrySelector: "urn:selector" }
  ]);
});

test("composition: a CompositionTransition, its source State and the CompositeState around them name each other", async () => {
  const model = await modelOf(await specDocument("graph-example-25.yamlld"));
  const { graph } = model;
  const composition = graph.entryTransitions.get("urn:ct:open-category")!;
  assert.equal(composition.kind, "composition");
  assert.deepEqual(composition.sources, ["urn:state:header"]);
  assert.equal(graph.vertices.get("urn:state:header")!.journey, "urn:journey:header");
  const page = graph.vertices.get("urn:state:page")!;
  assert.ok(page.kind === "composite" && ["urn:journey:body", "urn:journey:header"].every((child) => page.subjourneys.includes(child)));
  assert.ok([model, graph, composition].every(Object.isFrozen));
});

test("a StateCollection keeps its member transitions out of the Journey's", async () => {
  const collection = (declared: Json) => documentOf(["graph"],
    { id: "urn:list", type: "Journey", entries: [{ id: "urn:entry", type: "JourneyEntry", state: "urn:row" }], states: [{ id: "urn:row", type: "State" }] },
    { id: "urn:rows", type: "StateCollection", ...declared },
    { id: "urn:next", type: "AdjacentTransition", from: "urn:row", to: "urn:row" }
  );
  const { graph } = await modelOf(collection({ memberState: "urn:row", memberTransitions: ["urn:next"] }));
  assert.deepEqual(recordsOf(graph.stateCollections), [{ id: "urn:rows", member: "urn:row", memberTransitions: ["urn:next"] }]);
  assert.deepEqual(graph.journeys.get("urn:list")!.transitions, []);
  await invalid(collection({ memberState: "urn:row" }), /urn:next: a self adjacency must be a member transition/);
  await invalid(collection({ memberTransitions: ["urn:next"] }), /urn:rows\.memberState is required/);
});

test("CompositionTransition: listed by a State, owned by one composite, targeting a distinct sibling", async () => {
  const header = "graph-example-25.yamlld";
  await invalid(await edit(header, (document) => { find(document, "urn:ct:open-category").toEntry = "urn:entry:header"; }), /distinct direct child Journey/);
  await invalid(await edit(header, (document) => { find(document, "urn:ct:open-category").from = "urn:state:header"; }), /from is on the wrong node type/);
  await invalid(await edit(header, (document) => {
    const states = find(document, "urn:journey:site").states as Json[];
    states.push({ type: "CompositeState", id: "urn:state:second-page", label: "Second page", subjourneys: ["urn:journey:header", "urn:journey:body"] });
  }), /child of exactly one CompositeState/);
  await invalid(await edit(header, (document) => {
    const source = find(document, "urn:state:header");
    const transitions = source.toEntryTransitions as Json[];
    source.toEntryTransitions = transitions.filter((item) => item.id !== "urn:ct:open-category");
    document.nodes.push(transitions.find((item) => item.id === "urn:ct:open-category")!);
  }), /must be listed in toEntryTransitions of a State/);
  await invalid(await edit(header, (document) => { (find(document, "urn:journey:header").transitions = ["urn:ct:open-overview"]); }), /must reference AdjacentTransition or Transition/);
});

test("sibling and shared child Journeys validate", async () => {
  await load(await specDocument("graph-example-25.yamlld"));
  await load(fixture((document) => {
    (find(document, "urn:journey").states as Json[]).push({ id: "urn:composite-2", type: "CompositeState", label: "Again", subjourneys: ["urn:child"] });
  }));
});

test("Graph ownership and endpoints stay inside their Journey", async () => {
  await invalid(fixture((document) => { (find(document, "urn:journey").states as unknown[]).push("urn:start"); }), /belongs to more than one Journey/);
  await invalid(fixture((document) => { find(document, "urn:transition").to = "urn:composite"; }), /transition endpoints must belong to urn:child/);
  await invalid(fixture((document) => { find(document, "urn:journey").defaultEntry = "urn:child-entry"; }), /defaultEntry must belong to entries/);
  await invalid(fixture((document) => { delete find(document, "urn:composite").label; }), /label is required/);
});
