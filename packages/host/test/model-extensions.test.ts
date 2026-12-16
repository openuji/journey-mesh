// Model extensions and resolver selection in a suite: the model takes extensions that implement its extension
// contract, and a journey item selects a resolver by name with named policies, never a path (D13, D15).
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import type { JourneyPlanOperation } from "@journey-mesh/execution-model";
import { materialiseSuite, prepareSuite, validateSuite } from "../src/index.js";
import { suiteRecipe } from "../src/execute.js";
import { copyWithoutMaterializations } from "./support/derived-ujg.js";

const packages = fileURLToPath(new URL("../../", import.meta.url));
const ujgModel = join(packages, "model-ujg/src/plugin.ts");
const websiteExtension = fileURLToPath(new URL("./fixtures/ujg-website-extension.ts", import.meta.url));
const website = join(packages, "model-ujg/test/fixtures/ed/executable/website.yamlld");
const refs = (operation: JourneyPlanOperation) => operation.source!.references!;

type Suite = Readonly<{ model?: Record<string, unknown>; resolver?: unknown; modules?: Record<string, string> }>;

/** A suite with one website journey on the keyboard; its modules are written next to it. */
async function suite(t: test.TestContext, { model = {}, resolver, modules = {} }: Suite, materialise = false) {
  const directory = await mkdtemp(join(tmpdir(), "ujg-model-extension-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = await copyWithoutMaterializations(website, directory);
  for (const [name, text] of Object.entries(modules)) await writeFile(join(directory, name), text);
  const path = join(directory, "mesh.yaml");
  await writeFile(path, stringify({
    kind: "suite", outputDir: "reports",
    model: { use: ujgModel, extensions: [{ id: "test", use: websiteExtension }], ...model },
    modalitySelectors: { keyboard: { use: join(packages, "modality-selectors/src/plugin.ts"), options: { preset: "keyboard-only" } } },
    executors: { web: { use: fileURLToPath(new URL("./fixtures/materialising-executor.mjs", import.meta.url)), options: { name: "web", log: "events.jsonl" } } },
    tests: {
      site: {
        materialisation: "generated/site.ujg.yamlld",
        journeys: [{ id: "site", source, select: "urn:scenario:website", executor: "web", ...(resolver === undefined ? {} : { resolver }) }],
        inputModes: [{ id: "keyboard-only", journeys: { site: "keyboard" } }]
      }
    }
  }));
  if (materialise) {
    const res = await materialiseSuite(path);
    assert.equal(res.tests[0]!.kind, "materialised", JSON.stringify(res));
  }
  return path;
}

const compiledOf = async (path: string) => suiteRecipe(await prepareSuite(path)).tests[0].compiled;
const operations = async (path: string) => (await compiledOf(path)).plan.operations;
const movements = (items: readonly JourneyPlanOperation[]) => items.filter((operation) => operation.kind !== "state").map((operation) => refs(operation).graphNodeId);

test("a journey item selects an extension's resolver and overrides one policy; every operation records the resolver and its effective policies", async (t) => {
  const selected = await operations(await suite(t, { resolver: { use: "test/category-form", policies: { revisit: "header" } } }, true));
  assert.deepEqual(movements(selected), ["urn:ct:open-category", "urn:t:submit", "urn:ct:open-category"]);
  for (const operation of selected) {
    assert.equal(refs(operation).resolver, "test/category-form");
    assert.deepEqual(refs(operation).resolverPolicies, ["revisit=header", "submit=always"]);
  }
  const { plan, segments } = await compiledOf(await suite(t, {}, true));
  assert.deepEqual(movements(plan.operations), ["urn:ct:open-category", "urn:t:submit"]);
  assert.ok(plan.operations.every((operation) => refs(operation).resolver === "scenario"));
  // The resolver's plan-level evidence stays with its journey's segment; the test plan keeps only the host's own.
  assert.equal(plan.id, "site");
  assert.equal(plan.source, undefined);
  const references = segments.get("site")!.references!;
  assert.deepEqual(references.endpoints, ["urn:step:submit-category-form: quiescent"]);
  assert.deepEqual(references.notSelected, [
    "urn:step:submit-category-form: urn:ct:open-category at urn:journey:website / urn:journey:header: urn:state:navigation decided earlier in this Step"
  ]);
  assert.ok(Array.isArray(references.notReached));
});

test("model extensions: ids are unique and contain no slash; a model without an extension contract takes none", async (t) => {
  const twice = { extensions: [{ id: "test", use: websiteExtension }, { id: "test", use: websiteExtension }] };
  await assert.rejects(validateSuite(await suite(t, { model: twice })), /Duplicate model extension test/);
  await assert.rejects(validateSuite(await suite(t, { model: { extensions: [{ id: "a/b", use: websiteExtension }] } })), /model\.extensions\[0\]\.id a\/b must not contain "\/"/);
  const contractless = fileURLToPath(new URL("./fixtures/model.mjs", import.meta.url));
  await assert.rejects(validateSuite(await suite(t, { model: { use: contractless } })), /model \S+model\.mjs declares no extension contract; it takes no extensions/);
});

test("an extension must implement the model's extension contract: its id first, then what it creates", async (t) => {
  const extension = (contract: string, created: string) =>
    `export const journeyMeshPlugin = { kind: "model-extension", extensionContract: { id: ${JSON.stringify(contract)} }, parse() {}, create: () => (${created}) };\n`;
  const other = await suite(t, { model: { extensions: [{ id: "other", use: "./other.mjs" }] }, modules: { "other.mjs": extension("other/v1", "{}") } });
  await assert.rejects(validateSuite(other), /model\.extensions\.other extension contract other\/v1 is incompatible with model extension contract @journey-mesh\/ujg-model-extension\/v2/);
  const malformed = await suite(t, { model: { extensions: [{ id: "bad", use: "./bad.mjs" }] }, modules: { "bad.mjs": extension("@journey-mesh/ujg-model-extension/v2", "{ policies: {} }") } });
  await assert.rejects(validateSuite(malformed), /model\.extensions\.bad: A UJG model extension has no policies; it may declare resolvers/);
});

test("a resolver selection is a name and named policies: no traversal controls, no execution choices, nothing the resolver lacks", async (t) => {
  const rejects = async (options: Suite, message: RegExp) => assert.rejects(validateSuite(await suite(t, options)), message);
  await rejects({ resolver: { use: "scenario", edges: ["urn:ct:open-category"] } }, /Unknown setting tests\.site\.journeys\[0\]\.resolver\.edges/);
  await rejects({ resolver: { use: "scenario", policies: { scheduling: 1 } } }, /tests\.site\.journeys\[0\]\.resolver\.policies\.scheduling must be a nonempty string/);
  await rejects({ model: { options: { executionChoices: [{ step: "urn:step:submit-category-form", edge: "urn:ct:open-category" }] } } }, /Unknown option executionChoices/);
  await rejects({ resolver: { use: "test/nope" } }, /Unknown resolver test\/nope; available: scenario, test\/category-form, test\/account-confirmation, test\/account-notifications, test\/account-preferences, test\/open-category/);
  await rejects({ resolver: { use: "test/category-form", policies: { submit: "sometimes" } } }, /category-form has no submit policy sometimes; it supports always, never/);
  await rejects({ resolver: { use: "test/open-category", policies: { submit: "always" } } }, /Resolver test\/open-category has no named policies; it accepts none/);
});

test("structured resolver options reach the selected resolver independently of named policies", async (t) => {
  await assert.rejects(validateSuite(await suite(t, { resolver: { use: "scenario", options: { members: { "urn:collection:fixture": "urn:locator:fixture" } } } })),
    /Resolver scenario members: unknown StateCollection urn:collection:fixture/);
  await assert.rejects(validateSuite(await suite(t, { resolver: { use: "scenario", options: { payload: { nested: [1, true] } } } })), /Resolver scenario has no option payload/);
  await assert.rejects(validateSuite(await suite(t, { resolver: { use: "scenario", options: [] } })), /resolver.options must be an object/);
});
