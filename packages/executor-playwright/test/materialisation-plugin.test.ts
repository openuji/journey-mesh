// The `materialisation` option of the Playwright plugin: which policies there are, and what decides a generated document.
import assert from "node:assert/strict";
import test from "node:test";
import type { InteractionPolicy } from "../src/materialisation/policy.js";
import { journeyMeshPlugin, playwrightExecutorPlugin } from "../src/plugin.js";

const context = { configPath: "/suite/mesh.yaml", testId: "test", operations: [], requirements: [], env: {}, resolvePath: (path: string) => path, resolveOperation() { throw new Error("no operations"); } };
const inputsOf = async (options: Record<string, unknown>, plugin = journeyMeshPlugin) => plugin.materialisation!.inputs(await plugin.parse(options, context));

const own: InteractionPolicy<{ reverse: boolean }> = {
  name: "own", version: "7",
  parse: ({ reverse = false }) => { if (typeof reverse !== "boolean") throw new Error("reverse must be true or false"); return { reverse }; },
  canonical: () => ({ unknown: "never" }), startAfter: () => ({ at: "document" })
};

test("without a selection the provider uses its default policy, with the defaults spelled out", async () => {
  assert.deepEqual((await inputsOf({})).policy, { name: "accessible-navigation", version: "2", options: { overrides: [], shortcuts: [] } });
});

test("a project adds policies of its own and selects one by name", async () => {
  const plugin = playwrightExecutorPlugin({ policies: [own] });
  assert.deepEqual((await inputsOf({ materialisation: { policy: "own", options: { reverse: true } } }, plugin)).policy, { name: "own", version: "7", options: { reverse: true } });
  assert.equal((await inputsOf({}, plugin)).policy.name, "accessible-navigation", "adding one does not select it");
  assert.throws(() => playwrightExecutorPlugin({ policies: [{ ...own, name: "accessible-navigation" }] }), /more than one interaction policy accessible-navigation/);
});

test("an unknown policy, option or setting is rejected", async () => {
  await assert.rejects(async () => inputsOf({ materialisation: { policy: "own" } }), /Unknown interaction policy own; available: accessible-navigation/);
  await assert.rejects(async () => inputsOf({ materialisation: { options: { speed: 1 } } }), /Interaction policy accessible-navigation: Unknown option speed/);
  await assert.rejects(async () => inputsOf({ materialisation: { policies: [] } }), /Unknown option policies/);
  await assert.rejects(async () => inputsOf({ materialisation: { policy: "own", options: { reverse: 1 } } }, playwrightExecutorPlugin({ policies: [own] })), /Interaction policy own: reverse must be true or false/);
});

test("what decides the objects of a page is an input, and how the page is reached or recorded is not", async () => {
  const plain = await inputsOf({});
  const excluded = {
    headless: false, assertionTimeoutMs: 1, actionTimeoutMs: 1, navigationTimeoutMs: 1, launchOptions: { slowMo: 5 },
    contextOptions: { baseURL: "http://localhost:1", httpCredentials: { username: "u", password: "secret" }, storageState: "state.json", extraHTTPHeaders: { a: "b" }, recordVideo: { dir: "v" } }
  };
  assert.deepEqual(await inputsOf(excluded), plain);
  for (const [name, options] of Object.entries({
    browser: { browser: "firefox" }, "browser channel": { launchOptions: { channel: "chrome" } }, viewport: { contextOptions: { viewport: { width: 400, height: 800 } } }, locale: { contextOptions: { locale: "de" } },
    "an option this version does not know": { contextOptions: { invented: 1 } }, keyboard: { keyboard: { activation: "Enter" } }, transientUi: { transientUi: [{ role: "status" }] },
    "the attribute an entry is read from": { entryBindingAttribute: "data-entry" }
  })) assert.notDeepEqual((await inputsOf(options)).platform, plain.platform, name);
});

test("the attribute an entry is read from is a name, and a configuration without one has the inputs it had before it existed", async () => {
  assert.deepEqual(Object.keys((await inputsOf({})).platform), ["provider", "browser", "keyboard", "transientUi", "contextOptions"]);
  assert.equal((await inputsOf({ entryBindingAttribute: "data-entry" })).platform.entryBindingAttribute, "data-entry");
  await assert.rejects(async () => inputsOf({ entryBindingAttribute: 1 }), /entryBindingAttribute/);
});
