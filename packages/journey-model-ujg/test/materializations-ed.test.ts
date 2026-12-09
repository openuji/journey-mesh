import assert from "node:assert/strict";
import { copyFile, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { DiscoveredMaterialization } from "@openuji/journey-plugin";
import { compileUjgJourneyPlan, declareDiscoveredMaterializations, type CompileUjgJourneyPlanOptions, type UjgDocument } from "../src/index.js";
import { journeyMeshPlugin } from "../src/plugin.js";
import { readUjgText } from "../src/text.js";
import { followEdges, headerPage } from "./support/resolvers.js";

type Json = Record<string, unknown>;
type Document = Json & { "@context": unknown[]; nodes: Json[] };
const executable = new URL("./fixtures/ed/executable/", import.meta.url);
const read = async (name: string) => readUjgText(await readFile(new URL(name, executable), "utf8")) as Document;
const operability = "https://ujg.specs.openuji.org/ed/ns/operability.context.jsonld";
const reuse = "https://example.com/ujg/scenario/reuse#";

const found = (overrides: Partial<DiscoveredMaterialization> = {}): DiscoveredMaterialization => ({
  testId: "test", inputModeId: "keyboard-only", operationId: "op", transitionId: "urn:t:go", modalityId: "observability:keyboard", status: "found",
  steps: [{ kind: "move", moveKindId: "operability:previousStop" }, { kind: "move", moveKindId: "operability:nextStop", locatorId: "urn:c:go-locator" }, { kind: "activation" }],
  ...overrides
});

async function materializationsOf(document: unknown, transition: string, options: CompileUjgJourneyPlanOptions = {}) {
  const plan = await compileUjgJourneyPlan(document as UjgDocument, options);
  const operation = plan.operations.find((item) => item.kind === "transition" && item.transition.id === transition);
  assert.equal(operation?.kind, "transition");
  return operation.kind === "transition" && operation.interaction.kind === "input" ? operation.interaction.materializations : [];
}

test("a found path for an embedded Transition becomes a linked ED materialization that compiles, without changing the input", async () => {
  const input = await read("continuation.yamlld"), original = structuredClone(input);
  const { document, writes } = declareDiscoveredMaterializations(input, [found()]);
  assert.deepEqual(input, original);
  assert.deepEqual(writes, [{ transitionId: "urn:t:go", modalityId: "observability:keyboard", outcome: "added", materializationId: "urn:materialization:t:go:keyboard" }]);
  assert.ok((document["@context"] as unknown[]).includes(operability));
  const added = document.nodes.find((node) => (node as Json).id === "urn:materialization:t:go:keyboard") as Json;
  assert.deepEqual([added.type, added.materializationModality, added.materializationTransition], ["TransitionMaterialization", "ujgobservability:keyboard", "urn:t:go"]);
  const [materialization] = await materializationsOf(document, "urn:t:go");
  assert.equal(materialization.label, "Keyboard path");
  assert.deepEqual(materialization.steps.map((step) => [step.kind, step.moveKind?.id, step.locator?.id, step.previousStepId]), [
    ["move", "operability:previousStop", undefined, undefined],
    ["move", "operability:nextStop", "urn:c:go-locator", "urn:step:t:go:keyboard:1"],
    ["activation", undefined, undefined, "urn:step:t:go:keyboard:2"]
  ]);
});

test("transition IRIs under urn:transition: name their materialization and steps", async () => {
  const document = JSON.parse(JSON.stringify(await read("continuation.yamlld")).replaceAll('"urn:t:go"', '"urn:transition:login:submit"')) as Document;
  const { document: result } = declareDiscoveredMaterializations(document, [found({ transitionId: "urn:transition:login:submit", modalityId: "observability:pointer",
    steps: [{ kind: "move", moveKindId: "operability:pointAt", locatorId: "urn:c:go-locator" }, { kind: "activation" }] })]);
  const ids = result.nodes.map((node) => (node as Json).id);
  assert.ok(ids.includes("urn:materialization:login:submit:pointer"));
  assert.ok(ids.includes("urn:step:login:submit:pointer:2"));
  assert.equal((result.nodes.find((node) => (node as Json).id === "urn:materialization:login:submit:pointer") as Json).label, "Point at it and press");
});

test("a CompositionTransition takes a path; source-specific ones are kept unless one is replaced exactly", async () => {
  const header = await read("header.yamlld");
  const open = followEdges(headerPage, ["urn:ct:open-overview"]);
  const overview = declareDiscoveredMaterializations(header, [found({ transitionId: "urn:ct:open-overview", steps: [{ kind: "activation", locatorId: "urn:command:open-overview-locator" }] })]);
  assert.equal(overview.writes[0].outcome, "added");
  assert.deepEqual((await materializationsOf(overview.document, "urn:ct:open-overview", open)).map((item) => [item.id, item.sourceStateId]), [["urn:materialization:ct:open-overview:keyboard", undefined]]);
  const steps = [{ kind: "move", moveKindId: "operability:previousStop" }, { kind: "move", moveKindId: "operability:nextStop", locatorId: "urn:command:open-category-locator" }, { kind: "activation" }] as const;
  const category = (overrides: Partial<DiscoveredMaterialization>) => declareDiscoveredMaterializations(header, [found({ transitionId: "urn:ct:open-category", steps, ...overrides })]);
  assert.match(category({}).writes[0].note!, /already declares urn:material:from-compact-header, urn:material:from-header|already declares urn:material:from-header, urn:material:from-compact-header/);
  const replaced = category({ replaces: "urn:material:from-header" });
  assert.equal(replaced.writes[0].outcome, "replaced");
  const ids = replaced.document.nodes.map((node) => (node as Json).id);
  assert.ok(!ids.includes("urn:material:from-header:tab") && ids.includes("urn:material:from-compact-header:tab"));
  const choose = followEdges(headerPage, ["urn:ct:open-category"]);
  const [rewritten] = await materializationsOf(replaced.document, "urn:ct:open-category", choose);
  assert.deepEqual([rewritten.id, rewritten.steps.length], ["urn:material:from-header", 3]);
  const removed = category({ status: "at-target", steps: undefined, replaces: "urn:material:from-compact-header" });
  assert.equal(removed.writes[0].outcome, "removed");
  assert.ok(!removed.document.nodes.some((node) => String((node as Json).id).startsWith("urn:material:from-compact-header")));
});

test("relative IRIs under an inline @base are matched and removed; written IRIs are absolute", async () => {
  const document = await read("example-04-reuse.yamlld");
  document["@context"].splice(document["@context"].length - 1, 0, operability);
  document.nodes.push(
    { id: "#manual", type: "TransitionMaterialization", materializationTransition: "#save", materializationModality: "ujgobservability:keyboard", materializationSteps: ["#manual-1"] },
    { id: "#manual-1", type: "ActivationStep", stepLocator: "#save-address-locator" }
  );
  assert.deepEqual((await materializationsOf(document, `${reuse}save`)).map((item) => item.id), [`${reuse}manual`]);
  const removed = declareDiscoveredMaterializations(document, [found({ transitionId: `${reuse}save`, status: "at-target", steps: undefined, replaces: `${reuse}manual` })]);
  assert.equal(removed.writes[0].outcome, "removed");
  assert.ok(!removed.document.nodes.some((node) => ["#manual", "#manual-1"].includes((node as Json).id as string)));
  const added = declareDiscoveredMaterializations(removed.document, [found({ transitionId: `${reuse}save`, steps: [{ kind: "activation", locatorId: `${reuse}save-address-locator` }] })]);
  assert.equal(added.writes[0].materializationId, "urn:materialization:save:keyboard");
  assert.equal(((added.document["@context"] as unknown[]).at(-1) as Json)["@base"], "https://example.com/ujg/scenario/reuse");
  assert.deepEqual((await materializationsOf(added.document, `${reuse}save`)).map((item) => item.id), ["urn:materialization:save:keyboard"]);
});

test("only found paths of transitions in the document are written", async () => {
  const document = await read("continuation.yamlld");
  const { document: result, writes } = declareDiscoveredMaterializations(document, [
    found({ status: "at-target", steps: undefined }), found({ status: "not-found", steps: undefined, note: "never reached" }), found({ transitionId: "urn:t:elsewhere" }), found({ transitionId: "urn:s:home" })
  ]);
  assert.deepEqual(writes, []);
  assert.deepEqual(result, document);
});

test("the model plugin writes YAML-LD back as YAML-LD, and never writes the file itself", async () => {
  const directory = await mkdtemp(join(tmpdir(), "ujg-declare-ed-"));
  const source = join(directory, "continuation.yamlld");
  await copyFile(fileURLToPath(new URL("continuation.yamlld", executable)), source);
  const text = await readFile(source, "utf8");
  const compiler = await journeyMeshPlugin.create(undefined, {} as never, { extensions: {} });
  const declared = await compiler.declareMaterializations!(source, [found()]);
  assert.equal(declared.writes[0]?.outcome, "added");
  assert.ok(!declared.document!.trimStart().startsWith("{"));
  assert.ok((readUjgText(declared.document!) as Document).nodes.some((node) => node.id === "urn:materialization:t:go:keyboard"));
  assert.equal(await readFile(source, "utf8"), text, "the caller writes the document");
  await assert.rejects(compiler.declareMaterializations!("https://example.org/journey.ujg.yamlld", [found()]), /only in a local UJG document/);
});

test("declaring discovered paths rejects non-ED documents with unsupported-version", () => {
  const rc4Document = {
    "@context": ["https://ujg.specs.openuji.org/tr/1.0-rc4/ns/core.context.jsonld", "https://ujg.specs.openuji.org/tr/1.0-rc4/ns/graph.context.jsonld"],
    "@id": "urn:doc:rc4",
    "@type": "UJGDocument",
    nodes: [{ "@id": "urn:t:go", "@type": "Transition" }]
  };
  assert.throws(
    () => declareDiscoveredMaterializations(rc4Document, [found()]),
    /^UjgCompileError: unsupported-version: UJG 1\.0-rc4 is no longer supported; migrate to the ED$/
  );
});
