import assert from "node:assert/strict";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { stringify } from "yaml";
import { keyboardInputModalityId, nextStopMoveKindId } from "@journey-mesh/execution-model";
import { aliasedOperation, compileTest } from "../src/compile.js";
import type { TestConfig } from "../src/config/schema.js";
import { materialiseSuite, validateSuite } from "../src/index.js";
import { journeyMeshPlugin } from "../../model-ujg/src/plugin.js";
import { minimalFixture as fixture } from "../../model-ujg/test/ed-fixtures.js";

test("derived materialisations and imported provenance survive host plan composition", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ujg-host-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const document = fixture();
  const nodes = document.nodes.filter((node) => !["urn:material", "urn:move", "urn:activate"].includes(node["@id"]));
  document.nodes = [];
  document.imports = ["./nodes.json"];
  await writeFile(join(directory, "root.json"), JSON.stringify(document));
  await writeFile(join(directory, "nodes.json"), JSON.stringify({ ...document, "@id": "urn:imported", nodes, imports: [] }));
  const compiler = await journeyMeshPlugin.create(undefined, {} as never, { extensions: {} });
  const resolved = await compiler.materialisation!.resolvePath(join(directory, "root.json"), "urn:scenario");
  const movement = resolved.steps.find((step) => step.kind === "required-movement")!;
  const performed = {
    source: join(directory, "root.json"),
    movement,
    ways: {
      canonical: {
        label: "Select tab", modalityId: keyboardInputModalityId,
        steps: [{ kind: "move" as const, moveKindId: nextStopMoveKindId, locator: { declared: "urn:locator" } }, { kind: "activation" as const }]
      },
      fallbacks: []
    }
  };
  const generated = await compiler.materialisation!.write("test", [performed]);
  const { interaction } = await compiler.materialisation!.complete(performed);
  const ways = interaction.kind === "input" ? interaction.materializations.map(({ id }) => id) : [];
  const compiled = await compileTest({
    id: "test", inputModes: [], services: [], journeys: [{ id: "pages", executor: "web", select: "urn:scenario", source: "./root.json", operations: { selectTab: "urn:transition" } }]
  } satisfies TestConfig, compiler, join(directory, "mesh.yaml"), {}, { document: generated, waysOf: (journeyItem) => journeyItem === "pages" ? ways : [] });
  const operation = compiled.plan.operations.find((item) => item.kind === "transition")!;
  assert.equal(operation.kind, "transition");
  assert.equal(operation.segment, "pages");
  assert.equal(operation.source?.references?.specVersion, "ed");
  assert.equal(compiled.segments.get("pages")?.references?.specVersion, "ed");
  assert.deepEqual(operation.source?.references?.sourceDocumentIds, ["urn:imported"]);
  assert.equal(operation.interaction.kind, "input");
  if (operation.interaction.kind !== "input") throw new Error("Expected input interaction");
  assert.equal(operation.interaction.materializations.length, 1);
  assert.equal(operation.id, `pages/${operation.source?.references?.originalOperationId}`);
  assert.equal(aliasedOperation(compiled.segments, "pages.selectTab"), operation.id);
  assert.equal(aliasedOperation(compiled.segments, "pages.missing"), undefined);
  assert.ok(Object.isFrozen(operation.interaction.materializations[0]?.steps));
  assert.equal(compiled.views.get("root.json")?.format, "journey-map");
});

test("authored materialisations are refused and interactive tests require a generated materialisation before any setup", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ujg-preflight-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packages = new URL("../../", import.meta.url).pathname;
  const baseConfig = (materialisation?: string) => ({
    kind: "suite", outputDir: "reports", model: { use: join(packages, "model-ujg/src/plugin.ts") },
    modalitySelectors: { keyboard: { use: join(packages, "modality-selectors/src/plugin.ts"), options: { preset: "keyboard-only" } } },
    executors: { web: { use: new URL("./fixtures/materialising-executor.mjs", import.meta.url).pathname, options: { name: "web", log: "events.jsonl" } } },
    tests: {
      pages: {
        ...(materialisation ? { materialisation } : {}),
        journeys: [{ id: "pages", source: "model.json", select: "urn:scenario", executor: "web" }],
        inputModes: [{ id: "keyboard-only", journeys: { pages: "keyboard" } }]
      }
    }
  });
  const configPath = join(directory, "mesh.yaml");

  // 1. Authored materialisations in the UJG document are always refused before setup.
  const document = fixture();
  await writeFile(join(directory, "model.json"), JSON.stringify(document));
  await writeFile(configPath, stringify(baseConfig()));
  await assert.rejects(validateSuite(configPath), /Journey Mesh performs only generated materialisations, so remove authored materialisations/);
  await assert.rejects(access(join(directory, "events.jsonl")));

  // 2. Stripping authored materialisations without configuring a materialisation: path is refused for interactive tests.
  document.nodes = document.nodes.filter((node) => !["urn:material", "urn:move", "urn:activate"].includes(node["@id"]));
  await writeFile(join(directory, "model.json"), JSON.stringify(document));
  await assert.rejects(validateSuite(configPath), /Test pages requires user interaction and needs a materialisation: path generated with journey-mesh materialise/);
  await assert.rejects(access(join(directory, "events.jsonl")));

  // 3. With materialisation: configured, missing document fails preflight; after materialiseSuite, preflight passes.
  await writeFile(configPath, stringify(baseConfig("generated/pages.ujg.yamlld")));
  await assert.rejects(validateSuite(configPath), /There is no materialisation at .*pages\.ujg\.yamlld/);
  const result = await materialiseSuite(configPath);
  assert.equal(result.tests[0]!.kind, "materialised");
  assert.deepEqual((await validateSuite(configPath)).tests, ["pages"]);
});
