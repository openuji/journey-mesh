import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { aliasedOperation, compileTest } from "../src/compile.js";
import type { TestConfig } from "../src/config/schema.js";
import { journeyMeshPlugin } from "../../journey-model-ujg/src/plugin.js";
import { minimalFixture as fixture } from "../../journey-model-ujg/test/ed-fixtures.js";

test("materializations and imported provenance survive host plan composition", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ujg-host-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const document = fixture(), nodes = document.nodes;
  document.nodes = []; document.imports = ["./nodes.json"];
  await writeFile(join(directory, "root.json"), JSON.stringify(document));
  await writeFile(join(directory, "nodes.json"), JSON.stringify({ ...document, "@id": "urn:imported", nodes, imports: [] }));
  const compiler = await journeyMeshPlugin.create(undefined, {} as never, { extensions: {} });
  const compiled = await compileTest({
    id: "test", inputModes: [], services: [], journeys: [{ id: "pages", executor: "web", select: "urn:scenario", source: "./root.json", operations: { selectTab: "urn:transition" } }]
  } satisfies TestConfig, compiler, join(directory, "mesh.yaml"), {});
  const operation = compiled.plan.operations.find((item) => item.kind === "transition")!;
  assert.equal(operation.kind, "transition");
  assert.equal(operation.segment, "pages");
  assert.equal(operation.source?.references?.specVersion, "ed");
  assert.equal(compiled.segments.get("pages")?.references?.specVersion, "ed");
  assert.deepEqual(operation.source?.references?.sourceDocumentIds, ["urn:imported"]);
  assert.equal(operation.interaction.kind, "input");
  if (operation.interaction.kind !== "input") throw new Error("Expected input interaction");
  assert.equal(operation.interaction.materializations[0]?.id, "urn:material");
  assert.equal(operation.id, `pages/${operation.source?.references?.originalOperationId}`);
  assert.equal(aliasedOperation(compiled.segments, "pages.selectTab"), operation.id);
  assert.equal(aliasedOperation(compiled.segments, "pages.missing"), undefined);
  assert.ok(Object.isFrozen(operation.interaction.materializations[0]?.steps));
  assert.equal(compiled.views.get("root.json")?.format, "journey-map");
});

test("a keyboard transition without declared steps fails input mode preflight before any setup", async (t) => {
  const { stringify } = await import("yaml");
  const { validateSuite } = await import("../src/index.js");
  const { access } = await import("node:fs/promises");
  const directory = await mkdtemp(join(tmpdir(), "ujg-preflight-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packages = new URL("../../", import.meta.url).pathname;
  const config = {
    kind: "suite", outputDir: "reports", model: { use: join(packages, "journey-model-ujg/src/plugin.ts") },
    modalitySelectors: { keyboard: { use: join(packages, "journey-modality-selectors/src/plugin.ts"), options: { preset: "keyboard-only" } } },
    executors: { web: { use: new URL("./fixtures/executor.mjs", import.meta.url).pathname, options: { name: "web", log: "events.jsonl" } } },
    tests: { pages: { journeys: [{ id: "pages", source: "model.json", select: "urn:scenario", executor: "web" }], inputModes: [{ id: "keyboard-only", journeys: { pages: "keyboard" } }] } }
  };
  await writeFile(join(directory, "mesh.yaml"), stringify(config));
  const document = fixture();
  await writeFile(join(directory, "model.json"), JSON.stringify(document));
  assert.deepEqual((await validateSuite(join(directory, "mesh.yaml"))).tests, ["pages"]);
  document.nodes = document.nodes.filter((node) => !["urn:material", "urn:move", "urn:activate"].includes(node["@id"]));
  await writeFile(join(directory, "model.json"), JSON.stringify(document));
  await assert.rejects(validateSuite(join(directory, "mesh.yaml")), /Transition urn:transition has no TransitionMaterialization through observability:keyboard \(input mode keyboard-only\)/);
  await assert.rejects(access(join(directory, "events.jsonl")));
});
