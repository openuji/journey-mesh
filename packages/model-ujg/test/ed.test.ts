import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import { compileUjgJourneyPlan, loadUjgDocumentGraph, parseUjgDocument, UjgCompileError, type UjgDocument } from "../src/index.js";
import { readUjgText } from "../src/text.js";
import { specCommit } from "../src/versions/ed/vocabulary.js";
import { edContext, edFixture, find } from "./ed-fixtures.js";

type Json = Record<string, unknown>;
const spec = new URL("./fixtures/ed/spec/", import.meta.url);
const specDocument = async (name: string) => readUjgText(await readFile(new URL(name, spec), "utf8")) as Json & { nodes: Json[] };
const load = (document: unknown) => loadUjgDocumentGraph(structuredClone(document) as UjgDocument);
const fails = (document: unknown, code: UjgCompileError["code"], message: RegExp) =>
  assert.rejects(load(document), (error: unknown) => error instanceof UjgCompileError && error.code === code && message.test(error.message));
const invalid = (document: unknown, message: RegExp) => fails(document, "invalid-document", message);
const unsupportedFeature = (document: unknown, message: RegExp) => fails(document, "unsupported-feature", message);
const edit = async (name: string, change: (document: Json & { nodes: Json[] }) => void) => {
  const document = await specDocument(name);
  change(document);
  return document;
};
const fixture = (change: (document: ReturnType<typeof edFixture>) => void) => {
  const document = edFixture();
  change(document);
  return document;
};

test("every vendored specification example is a byte copy of its pinned source and validates from its file", async () => {
  const sources = JSON.parse(await readFile(new URL("sources.json", spec), "utf8")) as { commit: string; files: Record<string, { source: string; sha256: string }> };
  const names = (await readdir(spec)).filter((name) => name.endsWith(".yamlld")).sort();
  assert.equal(sources.commit, specCommit);
  assert.deepEqual(Object.keys(sources.files).sort(), names);
  for (const name of names) {
    assert.ok(sources.files[name].source.includes(specCommit), name);
    assert.equal(createHash("sha256").update(await readFile(new URL(name, spec))).digest("hex"), sources.files[name].sha256, name);
    await loadUjgDocumentGraph(new URL(name, spec));
  }
});

test("YAML-LD is read within what JSON can express; JSON-LD text is still read as JSON", async () => {
  const yaml = await readFile(new URL("graph-example-25.yamlld", spec), "utf8");
  assert.deepEqual(parseUjgDocument(yaml), parseUjgDocument(JSON.stringify(readUjgText(yaml))));
  assert.throws(() => readUjgText("a: &x 1\nb: *x\n"), /invalid-document: Invalid YAML-LD/);
  assert.throws(() => readUjgText("a: !custom 1\n"), /invalid-document: Invalid YAML-LD/);
  assert.throws(() => readUjgText("a: 1\n---\nb: 2\n"), /invalid-document: Invalid YAML-LD/);
  assert.throws(() => readUjgText("a: 1\na: 2\n"), /invalid-document: Invalid YAML-LD/);
  assert.throws(() => readUjgText("{ not json"), /invalid-document: Invalid JSON/);
});

test("ED compilation walks the Scenario and reports a State it cannot observe as unsupported, not invalid", async () => {
  await assert.rejects(compileUjgJourneyPlan(edFixture() as unknown as UjgDocument), /unsupported-feature: occurrence o\d+, checkpoint 0: No state ObservationBinding found for surface urn:surface:start/);
});

test("parsing resolves aliases and relative IRIs, flattens embedded nodes, and is idempotent", async () => {
  const parsed = parseUjgDocument(JSON.stringify(await specDocument("scenario-example-04.yamlld")));
  const base = "https://example.com/ujg/scenario/reuse";
  assert.equal(parsed["@id"], base);
  assert.deepEqual(parsed["@context"], ["core", "graph", "scenario", "condition"].map(edContext));
  const account = parsed.nodes!.find((item) => item["@id"] === `${base}#account`)!;
  assert.deepEqual(account.entries, [`${base}#account-entry`]);
  assert.deepEqual(account.states, [`${base}#address-form`]);
  assert.ok(parsed.nodes!.some((item) => item["@id"] === `${base}#address-fields` && item["@type"] === "State"));
  assert.deepEqual(parseUjgDocument(JSON.stringify(parsed)), parsed);
});

test("standard individuals written as compact IRIs keep the ids execution plans use", () => {
  const parsed = parseUjgDocument(JSON.stringify(edFixture()));
  const profile = parsed.nodes!.find((item) => item["@id"] === "urn:profile")!;
  const move = parsed.nodes!.find((item) => item["@id"] === "urn:move")!;
  assert.deepEqual(profile.inputModalities, ["observability:keyboard"]);
  assert.equal(move.stepMoveKind, "operability:nextItem");
});

test("contexts: one inline @base only, aggregate context and supported modules only", async () => {
  const document = edFixture();
  await unsupportedFeature({ ...document, "@context": [...document["@context"] as string[], { "@vocab": "urn:x" }] }, /Inline contexts other than one @base/);
  await unsupportedFeature({ ...document, "@context": [...document["@context"] as string[], edContext("runtime")] }, /ED module runtime is not supported/);
  await invalid(fixture((item) => { item["@context"] = (item["@context"] as string[]).filter((url) => !url.includes("scenario")); }), /class Scenario requires its ED scenario context/);
  await load(fixture((item) => {
    const rest = (item["@context"] as string[]).filter((url) => !["core", "graph", "surface"].some((module) => url.endsWith(`/${module}.context.jsonld`)));
    item["@context"] = ["https://ujg.specs.openuji.org/ed/ns/context.jsonld", ...rest];
  }));
});

test("an RC4 context, alone, among ED contexts or beside an inline @base, is no longer supported", async () => {
  const document = edFixture();
  const rc4 = (module: string) => `https://ujg.specs.openuji.org/tr/1.0-rc4/ns/${module}.context.jsonld`;
  for (const contexts of [[rc4("core"), rc4("graph")], [...document["@context"] as string[], rc4("graph")], [rc4("core"), { "@base": "urn:x" }]]) {
    await fails({ ...document, "@context": contexts }, "unsupported-version", /^unsupported-version: UJG 1\.0-rc4 is no longer supported; migrate to the ED$/);
  }
});

test("malformed text, a missing @context and a hand-made resolved graph are rejected", async () => {
  assert.throws(() => parseUjgDocument("{broken"), (error: unknown) => error instanceof UjgCompileError && error.code === "invalid-document");
  const { "@context": _context, ...document } = edFixture();
  await assert.rejects(compileUjgJourneyPlan(document as unknown as UjgDocument), /@context/);
  const graph = await load(edFixture());
  await assert.rejects(compileUjgJourneyPlan(structuredClone(graph)), /created by loadUjgDocumentGraph/);
});

test("node identity: relative IRIs need @base, blank nodes and conflicting repeats are unsupported", async () => {
  await unsupportedFeature(fixture((item) => item.nodes.push({ id: "#relative", type: "Command" })), /requires an explicit @base/);
  await unsupportedFeature(fixture((item) => item.nodes.push({ type: "Command" })), /blank node/);
  await unsupportedFeature(fixture((item) => item.nodes.push({ id: "urn:command", type: "Command", label: "Other" })), /conflicting node definitions/);
  await load(fixture((item) => item.nodes.push({ id: "urn:command", type: "Command" })));
});

test("a valid fixture covering composition, observation, entry binding, materialization and a Scenario validates", async () => {
  await load(edFixture());
});

test("Scenario structure: one root, one acyclic chain, a subject of the right class and no reference cycles", async () => {
  const reuse = "scenario-example-04.yamlld";
  await invalid(await edit(reuse, (document) => { delete find(document, "#billing-address").previous; }), /exactly one root Step/);
  await invalid(await edit(reuse, (document) => {
    find(document, "#billing-address").previous = "#review-address";
    find(document, "#review-address").previous = "#billing-address";
  }), /single connected, acyclic chain/);
  await invalid(await edit(reuse, (document) => { find(document, "#enter-address").subject = "#checkout"; }), /Scenario reference cycle/);
  await invalid(await edit(reuse, (document) => { find(document, "#enter-address").subject = "#address-fields"; }), /must reference CompositeState or Scenario/);
  await invalid(await edit(reuse, (document) => { find(document, "#review-address").previous = "#enter-address"; }), /previous must reference a Step of/);
  await invalid(await edit(reuse, (document) => { document.nodes = document.nodes.filter((item) => item.id !== "#enter-address"); }), /at least one Step/);
  await invalid(await edit(reuse, (document) => { find(document, "#enter-address").scenario = ["#address", "#checkout"]; }), /scenario must be one IRI reference/);
});

test("Conditions: only Steps declare them, each names a Condition, and conditional sets share a source", async () => {
  await invalid(await edit("scenario-example-04.yamlld", (document) => { find(document, "#enter-address").conditions = ["#address-form"]; }), /must reference Condition/);
  await invalid(await edit("scenario-example-04.yamlld", (document) => { find(document, "#checkout").conditions = ["#billing-required"]; }), /conditions is on the wrong node type/);
  await invalid(await edit("scenario-example-05.yamlld", (document) => { delete find(document, "#reject-credentials").condition; }), /must have exactly one condition/);
  await invalid(await edit("scenario-example-05.yamlld", (document) => { find(document, "#reject-credentials").from = "#login-error"; }), /share a common source State/);
  await invalid(await edit("condition-example-06.yamlld", (document) => {
    const cart = find(document, "urn:ujg:state:cart");
    find(document, "urn:ujg:state:payment").toEntryTransitions = cart.toEntryTransitions;
    delete cart.toEntryTransitions;
  }), /share a common source State/);
  await invalid(await edit("condition-example-07.yamlld", (document) => {
    const article = find(document, "urn:ujg:state:article");
    const [invoking, outgoing] = article.toEntryTransitions as Json[];
    article.toEntryTransitions = [invoking];
    (find(document, "urn:ujg:journey:reading").states as Json[]).push({ id: "urn:ujg:state:other", type: "State", toEntryTransitions: [outgoing] });
  }), /share a common source State/);
  await load(await edit("condition-example-07.yamlld", (document) => {
    (document["@context"] as string[]).push(edContext("effect"));
    document.nodes.push({ id: "urn:ujg:effect:open-privacy", type: "Effect" });
    find(document, "urn:ujg:it:adjust-privacy-settings").effect = "urn:ujg:effect:open-privacy";
  }));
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

test("Observability, entry binding and operability rules hold", async () => {
  await invalid(fixture((document) => { delete find(document, "urn:locator").role; }), /must constrain an accessible object/);
  await invalid(fixture((document) => { delete find(document, "urn:entry-binding").bindingValue; }), /bindingValue must be a string/);
  await invalid(fixture((document) => { delete find(document, "urn:activate").previousStep; }), /exactly one first step/);
  await invalid(fixture((document) => { find(document, "urn:material").materializationModality = "ujgobservability:pointer"; }), /pointer materializations cannot use focus moves/);
  await invalid(fixture((document) => {
    document.nodes.push({ id: "urn:material-2", type: "TransitionMaterialization", materializationTransition: "urn:transition", materializationModality: "ujgobservability:keyboard", materializationSteps: ["urn:press"] }, { id: "urn:press", type: "ActivationStep", stepLocator: "urn:locator" });
  }), /more than one TransitionMaterialization for one direction and input modality/);
  await load(fixture((document) => {
    document.nodes.push({ id: "urn:material-2", type: "TransitionMaterialization", materializationTransition: "urn:transition", materializationModality: "ujgobservability:pointer", materializationSteps: ["urn:click"] }, { id: "urn:click", type: "ActivationStep", stepLocator: "urn:locator" });
  }));
  await unsupportedFeature(fixture((document) => { find(document, "urn:material").type = "FallbackTransitionMaterialization"; }), /FallbackTransitionMaterialization is not supported/);

  await invalid(fixture((document) => { find(document, "urn:move").type = ["MoveStep", "ActivationStep"]; }), /materialization step types are exclusive/);
  await invalid(fixture((document) => { document.nodes.push({ id: "urn:bad-kind", type: ["FocusMoveKind", "MoveKind"] }); }), /move kind types are exclusive/);
  await invalid(fixture((document) => { document.nodes.push({ id: "urn:sideways", type: "MaterializationDirection" }); }), /only forward and backward directions exist/);
  await invalid(fixture((document) => { document.nodes.push({ id: "urn:orphan", type: "ActivationStep", stepLocator: "urn:locator" }); }), /materialization step has no owning materialization/);
  await invalid(fixture((document) => {
    (find(document, "urn:child").exits = [{ id: "urn:exit", type: "JourneyExit" }]);
    (find(document, "urn:journey").states as Json[]).push({ id: "urn:after", type: "State" });
    (find(document, "urn:journey").transitions = [{ id: "urn:cont", type: "Transition", from: "urn:composite", fromExit: "urn:exit", to: "urn:after" }]);
    find(document, "urn:material").materializationTransition = "urn:cont";
  }), /a transition with fromExit cannot be materialized/);
  await invalid(fixture((document) => { find(document, "urn:material").materializationDirection = "ujgoperability:forward"; }), /direction is required exactly for AdjacentTransition/);
  await invalid(fixture((document) => {
    find(document, "urn:transition").type = "AdjacentTransition";
    delete find(document, "urn:transition").command;
  }), /direction is required exactly for AdjacentTransition/);
  await invalid(fixture((document) => { find(document, "urn:material").materializationSourceState = "urn:done"; }), /source State must offer the entry transition or be nested in its source CompositeState/);
  await invalid(fixture((document) => {
    document.nodes.push({ id: "urn:material-2", type: "TransitionMaterialization", materializationTransition: "urn:transition", materializationModality: "ujgobservability:pointer", materializationSteps: ["urn:activate"] });
  }), /belongs to more than one materialization/);
  await invalid(fixture((document) => {
    document.nodes.push({ id: "urn:other-step", type: "MoveStep", stepMoveKind: "ujgoperability:nextStop" });
    find(document, "urn:activate").previousStep = "urn:other-step";
  }), /predecessor urn:other-step is outside the materialization/);
  await invalid(fixture((document) => { find(document, "urn:move").stepMoveKind = "ujgoperability:pointAt"; }), /pointAt requires pointer modality/);
  await invalid(fixture((document) => {
    document.nodes.push({ id: "urn:fork", type: "ActivationStep", previousStep: "urn:move", stepLocator: "urn:locator" });
    (find(document, "urn:material").materializationSteps as string[]).push("urn:fork");
  }), /two steps follow the same predecessor/);
  await invalid(fixture((document) => {
    document.nodes.push(
      { id: "urn:cycle-a", type: "MoveStep", previousStep: "urn:cycle-b", stepMoveKind: "ujgoperability:nextStop" },
      { id: "urn:cycle-b", type: "MoveStep", previousStep: "urn:cycle-a", stepMoveKind: "ujgoperability:nextStop" }
    );
    (find(document, "urn:material").materializationSteps as string[]).push("urn:cycle-a", "urn:cycle-b");
  }), /disconnected or cyclic step chain/);
});
