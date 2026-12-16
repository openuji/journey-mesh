// The document edge reads text into the flat, compact node form: contexts, identifiers and vocabulary, and nothing a
// specification domain decides.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import { compileUjgJourneyPlan, loadUjgDocumentGraph, parseUjgDocument, UjgCompileError, type UjgDocument } from "../../src/index.js";
import { readUjgText } from "../../src/text.js";
import { specCommit } from "../../src/versions/ed/vocabulary.js";
import { edContext, edFixture, minimalFixture } from "../ed-fixtures.js";
import { fails, fixture, invalid, load, spec, specDocument, unsupportedFeature } from "../support/documents.js";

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

test("normative compact and absolute standard IRIs parse to canonical IRIs, lower to internal execution ids, and remain idempotent", async () => {
  const parsed = parseUjgDocument(JSON.stringify(edFixture()));
  const profile = parsed.nodes!.find((item) => item["@id"] === "urn:profile")!;
  const move = parsed.nodes!.find((item) => item["@id"] === "urn:move")!;
  assert.deepEqual(profile.inputModalities, ["https://ujg.specs.openuji.org/ed/ns/observability#keyboard"]);
  assert.equal(move.stepMoveKind, "https://ujg.specs.openuji.org/ed/ns/operability#nextItem");
  assert.deepEqual(parseUjgDocument(JSON.stringify(parsed)), parsed);

  const absoluteFixture = fixture((item) => {
    item.nodes.find((node) => node.id === "urn:profile")!.inputModalities = ["https://ujg.specs.openuji.org/ed/ns/observability#keyboard"];
    item.nodes.find((node) => node.id === "urn:material")!.materializationModality = "https://ujg.specs.openuji.org/ed/ns/observability#keyboard";
    item.nodes.find((node) => node.id === "urn:move")!.stepMoveKind = "https://ujg.specs.openuji.org/ed/ns/operability#nextItem";
  });
  assert.deepEqual(parseUjgDocument(JSON.stringify(absoluteFixture)), parsed);

  const executable = minimalFixture();
  const executableAbsolute = structuredClone(executable);
  executableAbsolute.nodes.find((node) => node["@id"] === "urn:profile")!.inputModalities = ["https://ujg.specs.openuji.org/ed/ns/observability#keyboard"];
  executableAbsolute.nodes.find((node) => node["@id"] === "urn:material")!.materializationModality = "https://ujg.specs.openuji.org/ed/ns/observability#keyboard";
  executableAbsolute.nodes.find((node) => node["@id"] === "urn:move")!.stepMoveKind = "https://ujg.specs.openuji.org/ed/ns/operability#nextItem";
  for (const candidate of [executable, executableAbsolute]) {
    const plan = await compileUjgJourneyPlan(candidate as UjgDocument, { journeyId: "urn:scenario" });
    const go = plan.operations.find((op) => op.kind === "transition" && op.transition.id === "urn:transition");
    assert.equal(go?.kind, "transition");
    assert.equal(go.interaction.kind, "input");
    assert.equal(go.interaction.requiredInputModalityProfiles[0]?.modalities[0]?.id, "observability:keyboard");
    assert.equal(go.interaction.materializations[0]?.modality.id, "observability:keyboard");
    assert.equal(go.interaction.materializations[0]?.steps[0]?.moveKind?.id, "operability:nextItem");
  }
});

test("invalid unprefixed internal identifiers and undeclared ED prefixes never resolve to standard individuals", async () => {
  await invalid(fixture((item) => {
    item.nodes.find((node) => node.id === "urn:profile")!.inputModalities = ["observability:keyboard"];
  }), /Missing UJG node observability:keyboard/);
  await invalid(fixture((item) => {
    item.nodes.find((node) => node.id === "urn:material")!.materializationModality = "observability:keyboard";
  }), /Missing UJG node observability:keyboard/);
  await invalid(fixture((item) => {
    item.nodes.find((node) => node.id === "urn:move")!.stepMoveKind = "operability:nextItem";
  }), /Missing UJG node operability:nextItem/);
  await invalid(fixture((item) => {
    item.nodes.find((node) => node.id === "urn:material")!.materializationDirection = "operability:forward";
  }), /Missing UJG node operability:forward/);
  await invalid(fixture((item) => {
    item["@context"] = (item["@context"] as string[]).filter((url) => !url.includes("observability"));
    item.nodes = [{ id: "urn:ref", type: "State", label: "x" }, { id: "urn:mat", type: "TransitionMaterialization", materializationTransition: "urn:transition", materializationModality: "ujgobservability:keyboard", materializationSteps: ["urn:move"] }];
  }), /prefix ujgobservability: requires its ED observability context/);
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
